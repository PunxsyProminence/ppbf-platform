// Real PostgreSQL proof of closing a list of options (improvementOutcomes.ts; SHADOW_IMPROVE_DESIGN.md 7.2, "Close
// without accepting"; App Overwatch's GO 8299785007 and 8299864730 on #3005), over the full schema:
//
//   - who: each person the draft's own read refuses is refused here with the same answer, and nothing is written;
//   - what is stored: one row, with no words, limit or option, and one audit row that names the draft and the way only;
//   - once: the same request again gets the first result; any other, and a key used for anything else, is a conflict
//     that names what is stored, and only to a person who could read it;
//   - two at once, each on its own connection: two closes with one key and with two, one key for two lists, a seat or an
//     athlete that goes while a close waits, a wait that is too long, a deadlock;
//   - the final purge, with its real script, whichever is first, and one the database ended and ran again: no row in any
//     table names the athlete, and nothing the audit row holds, its time included, leads back to them.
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
import type { CloseDraftRequest } from './improvementOutcomes';

jest.setTimeout(180_000);

const SCRIPTS = path.resolve(__dirname, '../../../scripts');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const DATA_DIR = path.join(os.tmpdir(), `ppbf-improvement-outcomes-pg-test-${Date.now()}`);
const DB_NAME = 'ppbf_test_improvement_outcomes';
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<Record<string, unknown>>;

const GYM = 'org-oc-a';
const OTHER_GYM = 'org-oc-b';
const COACH = 'acct-oc-coach';
const ADMIN = 'acct-oc-admin';
const LEAVING = 'acct-oc-leaving';
const ENDED = 'acct-oc-ended';
const LAPSED = 'acct-oc-lapsed';
const OFF = 'acct-oc-off';
const OTHER_COACH = 'acct-oc-other-coach';
const PARENT = 'acct-oc-parent';
const LOGIN = 'acct-oc-login';
const SEATED = 'acct-oc-seated';
const OWNER = 'acct-oc-owner';
const ATHLETE = 'ath-oc-one';
const GONE = 'ath-oc-gone';
const KEY = 'bk_oc_jab';

const actor = (accountId: string, organizationId: string, role: ActorIdentity['role'], athleteId: string | null = null): ActorIdentity =>
  ({ accountId, organizationId, role, athleteId });
const coach = actor(COACH, GYM, 'coach');
const admin = actor(ADMIN, GYM, 'organization_admin');

type Row = Record<string, unknown>;
let port: number;
let server: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;
let pilotDb: typeof import('./db');
let outcomes: typeof import('./improvementOutcomes');
let drafts: typeof import('./improvementDrafts');
let access: typeof import('./access');
let audit: typeof import('./audit');

const connectionString = (name: string) => `postgres://postgres:postgres@localhost:${port}/${name}`;
async function connect(name = DB_NAME): Promise<Client> {
  const client = new Client({ connectionString: connectionString(name) });
  // A session this suite ends reports an error on its client.
  client.on('error', () => {});
  await client.connect();
  return client;
}
const sql = async (text: string, params: unknown[] = []): Promise<Row[]> => (await db.query(text, params)).rows;

const LIMITS = {
  heat_exposure_minutes_per_session: 'not_set', weight_cut_max_percent_body_weight: 'not_set', supervision: 'not_set',
  highest_allowed_stage: 'not_set', max_hard_open_sessions_per_7_days: 'not_set',
};

async function addAthlete(athlete: string, org = GYM): Promise<void> {
  await sql(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Fixture Athlete', '2011-04-03', 'fixture', 'active', 'Fixture', true, $3, now(), now())`,
    [org, athlete, org === GYM ? COACH : OTHER_COACH],
  );
}
/** A list as the writer stores it, with no options: closing one reads none. Returns its id. */
async function listFor(athlete = ATHLETE, over: Row = {}): Promise<string> {
  const org = (over.organization_id as string | undefined) ?? GYM;
  const row = {
    organization_id: org, row_id: randomUUID(), row_kind: 'asked', athlete_id: athlete, created_by_account_id: org === GYM ? COACH : OTHER_COACH,
    request_key: `ask-${randomUUID()}`, limit_rows: LIMITS, target_kind: 'behaviour', behaviour_key: KEY, algorithm_version: 'improve-fixture',
    ordering: 'unordered', list: { options: [], pastALimit: [] }, ...over,
  };
  await sql('insert into pilot.improvement_drafts select * from jsonb_populate_record(null::pilot.improvement_drafts, $1::jsonb)', [JSON.stringify(row)]);
  return row.row_id;
}
const addGap = (gap: string, athlete: string) => sql(
  `insert into pilot.progression_gaps (gap_id, organization_id, athlete_id, coach_account_id, gap_type, gap_description, detected_from)
   values ($1, $2, $3, $4, 'technique', 'Fixture gap', 'coach_observation')`, [gap, GYM, athlete, COACH]);
/** An accepted option on a list, as 13c-2 will store it. */
async function accepted(draftId: string): Promise<string> {
  const rowId = randomUUID();
  const [{ decision_id }] = await sql(
    `insert into pilot.shadow_decisions (organization_id, athlete_id, decision_text, expected_outcome, decided_by_account_id, decided_by_role)
     values ($1, $2, 'Fixture decision', 'Fixture outcome', $3, 'coach') returning decision_id`, [GYM, ATHLETE, COACH]);
  await sql(
    `insert into pilot.workout_templates (organization_id, template_id, lineage_id, version, name, session_type, duration_minutes, intent)
     values ($1, 't-oc', 't-oc', 1, 'Pads', 'technical', 30, 'intent') on conflict do nothing`, [GYM]);
  await sql('insert into pilot.improvement_drafts select * from jsonb_populate_record(null::pilot.improvement_drafts, $1::jsonb)', [JSON.stringify({
    organization_id: GYM, row_id: rowId, draft_id: draftId, row_kind: 'outcome', athlete_id: ATHLETE, created_by_account_id: COACH, request_key: `acc-${rowId}`,
    limit_rows: LIMITS, outcome: 'accepted', option_kind: 'workout', option_lineage: 't-oc', option_version: 1, option_contact_level: 'none',
    option_from_full_list: false, confirmations: [], decision_id,
  })]);
  return rowId;
}

const request = (draftId: string, over: Partial<CloseDraftRequest> = {}): CloseDraftRequest => ({ draftId, requestKey: `close-${randomUUID()}`, closedAs: 'none', ...over });
const close = (who: ActorIdentity, draftId: string, over: Partial<CloseDraftRequest> = {}) => outcomes.closeImprovementDraft(who, request(draftId, over));
const outcomeRows = (draftId: string) => sql(`select * from pilot.improvement_drafts where draft_id = $1::uuid and row_kind = 'outcome'`, [draftId]);
const auditRows = (draftId: string) => sql(`select * from pilot.audit_events where entity_type = 'improvement_draft' and entity_id = $1`, [draftId]);
type Answer = { value?: unknown; refused?: { status?: number; code?: string; message?: string } };
/** How a request ended: its value, or its refusal as a person is told it. */
const answer = (run: Promise<unknown>): Promise<Answer> => run.then((value) => ({ value }), (error: { status?: number; code?: string; message?: string }) => (
  { refused: { status: error.status, code: error.code, message: error.message } }));
const HIDDEN = { refused: { status: 404, code: 'IMPROVEMENT_DRAFT_NOT_FOUND', message: 'That list of options was not found.' } };
const TRY_AGAIN = { refused: { status: 409, code: 'IMPROVEMENT_DRAFT_TRY_AGAIN', message: 'Something else was being saved at the same moment. Nothing was saved. Try again.' } };
const reused = (draftId: string | null) => ({ refused: { status: 409, code: 'IMPROVEMENT_DRAFT_REQUEST_KEY_REUSED',
  message: `This request was already used for another list of options${draftId === null ? '' : ` (${draftId})`}.` } });
const already = (words: string, outcomeId: unknown) => ({ refused: { status: 409, code: 'IMPROVEMENT_DRAFT_ALREADY_ANSWERED', message: `${words} (${outcomeId}).` } });
const CLOSED_NONE = 'This list was already closed: none of the options';
const CLOSED_ELSE = 'This list was already closed: something else was chosen';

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
const ON_THE_DRAFT = '%from pilot.improvement_drafts%for update%';
const ON_THE_KEY = '%insert into pilot.improvement_drafts%';
/** Runs `during` on a session of its own that holds the draft's first row, then lets go. */
async function whileHeld(draftId: string, during: (holder: Client) => Promise<void>): Promise<void> {
  const holder = await connect();
  try {
    await holder.query('begin');
    await holder.query('select 1 from pilot.improvement_drafts where row_id = $1::uuid for update', [draftId]);
    await during(holder);
    await holder.query('commit');
  } finally {
    await holder.end();
  }
}

const deletedLongAgo = (athlete: string) => sql(
  `update pilot.athletes set active_flag = false, deleted_at = now() - interval '3 years' where organization_id = $1 and athlete_id = $2`, [GYM, athlete]);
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

  for (const org of [GYM, OTHER_GYM]) await sql(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [org]);
  for (const [account, role, org, seat] of [
    [COACH, 'coach', GYM, 'coach'], [ADMIN, 'organization_admin', GYM, 'organization_admin'], [LEAVING, 'coach', GYM, 'coach'], [ENDED, 'coach', GYM, 'coach'], [LAPSED, 'coach', GYM, 'coach'],
    [OFF, 'coach', GYM, 'coach'], [OTHER_COACH, 'coach', OTHER_GYM, 'coach'], [PARENT, 'parent', GYM, null], [LOGIN, 'athlete', GYM, null], [SEATED, 'athlete', GYM, 'athlete'],
  ]) {
    await sql(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`, [account, role, org]);
    if (seat) await sql('insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, $4)', [account, org, seat, account !== LAPSED]);
  }
  await sql('update pilot.accounts set active_flag = false where account_id = $1', [OFF]);
  for (const [org, by] of [[GYM, COACH], [OTHER_GYM, OTHER_COACH]]) {
    await sql(`insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id) values ($1, $2, 'Fixture key', 'SK-JAB-01', $3)`, [org, KEY, by]);
    await addAthlete(ATHLETE, org);
  }
  await addAthlete(GONE);

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionString(DB_NAME);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  pilotDb = await import('./db');
  access = await import('./access');
  audit = await import('./audit');
  drafts = await import('./improvementDrafts');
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

describe('who may close a list', () => {
  test('each person the read refuses gets the read\'s own answer, and nothing is written', async () => {
    const id = await listFor();
    const gone = await listFor(GONE);
    await sql('update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2', [GYM, GONE]);
    for (const [who, draftId] of [
      [actor(OWNER, GYM, 'platform_owner'), id], [actor(PARENT, GYM, 'parent'), id], [actor(LOGIN, GYM, 'athlete', ATHLETE), id],
      [actor(SEATED, GYM, 'coach', ATHLETE), id], [actor(LAPSED, GYM, 'coach'), id], [actor(OFF, GYM, 'coach'), id], [actor(COACH, GYM, 'board'), id],
      [actor(OTHER_COACH, OTHER_GYM, 'coach'), id], [actor(OTHER_COACH, GYM, 'coach'), id],
      [coach, gone], [coach, randomUUID()], [coach, 'not-a-list'], [coach, `${id}x`],
    ] as const) {
      expect([who.accountId, draftId, await answer(close(who, draftId))]).toEqual([who.accountId, draftId, HIDDEN]);
    }
    expect([await outcomeRows(id), await outcomeRows(gone), await auditRows(id), await auditRows(gone)]).toEqual([[], [], [], []]);
    // The list itself is there, and is closed by someone who may.
    expect(await close(coach, id)).toEqual(expect.objectContaining({ created: true }));
  });

  test('an outcome\'s own id is not a list', async () => {
    const id = await listFor();
    const { outcomeId } = await close(coach, id);
    expect(await answer(close(coach, outcomeId))).toEqual(HIDDEN);
  });

  test.each<[string, Row, string]>([
    ['a reason of the other list', { reason: 'right_level_now' }, 'IMPROVEMENT_OUTCOME_REASON'],
    ['a reason in words', { reason: 'Because' }, 'IMPROVEMENT_OUTCOME_REASON'],
    ['a reason with a space after it', { reason: 'not_right_now ' }, 'IMPROVEMENT_OUTCOME_REASON'],
    ['a reason every object has', { reason: 'toString' }, 'IMPROVEMENT_OUTCOME_REASON'],
    ['an empty reason', { reason: '' }, 'IMPROVEMENT_OUTCOME_REASON'],
    ['two reasons', { reason: ['not_right_now'] }, 'IMPROVEMENT_OUTCOME_REASON'],
    ['an athlete', { athleteId: ATHLETE }, 'IMPROVEMENT_OUTCOME_UNKNOWN_FIELD'],
    ['no way of closing', { closedAs: undefined }, 'IMPROVEMENT_DRAFT_CLOSED_AS'],
    ['another way of closing', { closedAs: 'accepted' }, 'IMPROVEMENT_DRAFT_CLOSED_AS'],
    ['no key', { requestKey: undefined }, 'IMPROVEMENT_DRAFT_REQUEST_KEY'],
    ['a key with a space', { requestKey: 'a key' }, 'IMPROVEMENT_DRAFT_REQUEST_KEY'],
  ])('a request with %s is refused, and nothing is written', async (_name, over, code) => {
    const id = await listFor();
    expect(await answer(close(coach, id, over as Partial<CloseDraftRequest>))).toEqual({ refused: expect.objectContaining({ status: 400, code }) });
    expect(await outcomeRows(id)).toEqual([]);
  });
});

describe('what a close stores', () => {
  test.each(['none', 'something_else'] as const)('closed as %s: one row with no words, limit or option, and one audit row that names the draft and the way', async (closedAs) => {
    const id = await listFor();
    const sent = request(id, { closedAs });
    const closed = await outcomes.closeImprovementDraft(admin, sent);
    const rows = await outcomeRows(id);
    expect(rows).toEqual([{
      organization_id: GYM, row_id: closed.outcomeId, draft_id: id, row_kind: 'outcome', athlete_id: ATHLETE, created_by_account_id: ADMIN, created_at: expect.any(Date),
      request_key: sent.requestKey, limit_rows: null, deidentified_at: null, target_kind: null, behaviour_key: null, gap_id: null, harder_lineage: null, harder_version: null,
      harder_level: null, asked_on: null, target_chosen_on: null, algorithm_version: null, ordering: null, list: null, outcome: 'closed', option_kind: null, option_lineage: null,
      option_version: null, option_demand_level: null, option_contact_level: null, option_from_full_list: null, closed_as: closedAs, reason: null, confirmations: null,
      without_7_day_number: null, decided_on: closed.closedOn, decision_id: null,
    }]);
    const [{ day }] = await sql(`select to_char(pilot.improvement_drafts_gym_day(now()), 'YYYY-MM-DD') as day`);
    expect(closed).toEqual({ created: true, outcomeId: closed.outcomeId, draftId: id, closedAs, reason: null, closedOn: day });
    expect((await auditRows(id)).map(({ event_type, actor_account_id, actor_role, organization_id, details }) => ({ event_type, actor_account_id, actor_role, organization_id, details })))
      .toEqual([{ event_type: 'update', actor_account_id: ADMIN, actor_role: 'organization_admin', organization_id: GYM, details: { outcome: 'closed', closed_as: closedAs } }]);
    // The list reads as it did.
    expect((await drafts.readImprovementDraft(coach, id)).draftId).toBe(id);
  });

  test.each(['not_right_now', 'already_has_a_plan', 'nothing_here_fits'] as const)('closed with the reason %s: its code is on the row and in the answer, and not in the audit row', async (reason) => {
    const id = await listFor();
    expect(await close(coach, id, { reason })).toEqual(expect.objectContaining({ created: true, reason }));
    expect(await outcomeRows(id)).toEqual([expect.objectContaining({ closed_as: 'none', reason })]);
    expect((await auditRows(id)).map((row) => row.details)).toEqual([{ outcome: 'closed', closed_as: 'none' }]);
  });

  test('a reason left out, and one that is null, are none', async () => {
    for (const over of [{}, { reason: undefined }, { reason: null }]) {
      const id = await listFor();
      expect(await close(coach, id, over)).toEqual(expect.objectContaining({ created: true, reason: null }));
      expect(await outcomeRows(id)).toEqual([expect.objectContaining({ reason: null })]);
    }
  });

  test('if its audit row cannot be written, the list stays open', async () => {
    const id = await listFor();
    jest.spyOn(audit, 'writePilotAuditEvent').mockRejectedValueOnce(new Error('no audit'));
    await expect(close(coach, id)).rejects.toThrow('no audit');
    expect(await outcomeRows(id)).toEqual([]);
  });
});

describe('once', () => {
  test('the same request again, from anyone who reaches the athlete: the first result, and nothing written', async () => {
    const id = await listFor();
    const sent = request(id);
    const first = await outcomes.closeImprovementDraft(coach, sent);
    for (const who of [coach, admin]) expect(await outcomes.closeImprovementDraft(who, { ...sent, draftId: id.toUpperCase() })).toEqual({ ...first, created: false });
    expect([(await outcomeRows(id)).length, (await auditRows(id)).length]).toEqual([1, 1]);
  });

  test('the same request with another reason, or none, gets the first one back', async () => {
    const id = await listFor();
    const sent = request(id, { reason: 'not_right_now' });
    const first = await outcomes.closeImprovementDraft(coach, sent);
    for (const reason of ['nothing_here_fits', null, undefined] as const) {
      expect(await outcomes.closeImprovementDraft(coach, { ...sent, reason })).toEqual({ ...first, created: false, reason: 'not_right_now' });
    }
    expect(await outcomeRows(id)).toEqual([expect.objectContaining({ reason: 'not_right_now' })]);
  });

  test('any second outcome is a conflict that names the one stored', async () => {
    const [none, other, taken] = [await listFor(), await listFor(), await listFor()];
    // With a reason, which a conflict does not tell.
    const sent = request(none, { reason: 'not_right_now' });
    const first = await outcomes.closeImprovementDraft(coach, sent);
    expect(await answer(outcomes.closeImprovementDraft(coach, { ...sent, closedAs: 'something_else' }))).toEqual(already(CLOSED_NONE, first.outcomeId));
    expect(await answer(close(coach, none))).toEqual(already(CLOSED_NONE, first.outcomeId));
    const second = await close(coach, other, { closedAs: 'something_else' });
    expect(await answer(close(coach, other, { closedAs: 'something_else' }))).toEqual(already(CLOSED_ELSE, second.outcomeId));
    const acceptance = await accepted(taken);
    expect(await answer(close(coach, taken))).toEqual(already('An option on this list was already accepted', acceptance));
    // Even with the acceptance's own key.
    expect(await answer(close(coach, taken, { requestKey: `acc-${acceptance}` }))).toEqual(already('An option on this list was already accepted', acceptance));
    expect((await outcomeRows(none)).length + (await outcomeRows(other)).length + (await outcomeRows(taken)).length).toBe(3);
  });

  test('a key used to ask, for this list or another, or to close another, is a conflict that names that list', async () => {
    const id = await listFor(ATHLETE, { request_key: 'ask-own-key' });
    const other = await listFor(ATHLETE, { request_key: 'ask-other-key' });
    await close(coach, other, { requestKey: 'close-other-key' });
    expect(await answer(close(coach, id, { requestKey: 'ask-own-key' }))).toEqual({ refused: { status: 409, code: 'IMPROVEMENT_DRAFT_REQUEST_KEY_REUSED',
      message: 'This request was already used to ask for this list. Send the answer as a new request.' } });
    for (const requestKey of ['ask-other-key', 'close-other-key']) expect(await answer(close(coach, id, { requestKey }))).toEqual(reused(other));
    expect(await outcomeRows(id)).toEqual([]);
    // The same key in another gym is that gym's own.
    const far = await listFor(ATHLETE, { organization_id: OTHER_GYM });
    expect(await close(actor(OTHER_COACH, OTHER_GYM, 'coach'), far, { requestKey: 'close-other-key' })).toEqual(expect.objectContaining({ created: true }));
  });

  test('a list the caller cannot read is not named', async () => {
    await addAthlete('ath-oc-unread');
    await listFor('ath-oc-unread', { request_key: 'ask-unread' });
    await sql('update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2', [GYM, 'ath-oc-unread']);
    expect(await answer(close(coach, await listFor(), { requestKey: 'ask-unread' }))).toEqual(reused(null));
  });

  test('a key that closed a list cannot ask for one: a conflict that names the closed list, and no row', async () => {
    const id = await listFor();
    await close(coach, id, { requestKey: 'closed-then-asked' });
    const asked = { athleteId: ATHLETE, target: { kind: 'behaviour' as const, behaviourKey: KEY }, harderThan: null, gapId: null, requestKey: 'closed-then-asked' };
    expect(await answer(drafts.askImprovementDraft(coach, asked))).toEqual(reused(id));
    expect((await sql('select row_kind from pilot.improvement_drafts where request_key = $1', ['closed-then-asked'])).map((row) => row.row_kind)).toEqual(['outcome']);
  });
});

describe('two at once', () => {
  test('two closes with one key: one is written, and both get it', async () => {
    const id = await listFor();
    const sent = request(id);
    let both: Answer[] = [];
    let run: Promise<Answer[]> | undefined;
    await whileHeld(id, async () => {
      run = Promise.all([answer(outcomes.closeImprovementDraft(coach, sent)), answer(outcomes.closeImprovementDraft(admin, sent))]);
      await waiting(ON_THE_DRAFT, 2);
    });
    both = await (run as Promise<Answer[]>);
    const values = both.map(({ value }) => value as { created: boolean; outcomeId: string });
    expect(values.map(({ created }) => created).sort()).toEqual([false, true]);
    expect(values[0].outcomeId).toBe(values[1].outcomeId);
    expect([(await outcomeRows(id)).length, (await auditRows(id)).length]).toEqual([1, 1]);
  });

  test('two closes with two keys: one is written, and the other is told of it', async () => {
    const id = await listFor();
    let run: Promise<Answer[]> | undefined;
    await whileHeld(id, async () => {
      run = Promise.all([answer(close(coach, id)), answer(close(admin, id, { closedAs: 'something_else' }))]);
      await waiting(ON_THE_DRAFT, 2);
    });
    const both = await (run as Promise<Answer[]>);
    const [stored, ...more] = await outcomeRows(id);
    expect(more).toEqual([]);
    expect(both.filter(({ value }) => value !== undefined)).toEqual([{ value: expect.objectContaining({ created: true, outcomeId: stored.row_id }) }]);
    expect(both.filter(({ refused }) => refused !== undefined)).toEqual([already(stored.closed_as === 'none' ? CLOSED_NONE : CLOSED_ELSE, stored.row_id)]);
    expect((await auditRows(id)).length).toBe(1);
  });

  test.each([['committed: a conflict that names the other list', true], ['undone: this one closes', false]])('one key for two lists, the other first and %s', async (_name, commits) => {
    const [id, other] = [await listFor(), await listFor()];
    const requestKey = `both-${randomUUID()}`;
    const first = await connect();
    try {
      await first.query('begin');
      await first.query(
        `insert into pilot.improvement_drafts (organization_id, draft_id, row_kind, athlete_id, created_by_account_id, request_key, outcome, closed_as)
         values ($1, $2::uuid, 'outcome', $3, $4, $5, 'closed', 'none')`, [GYM, other, ATHLETE, COACH, requestKey]);
      const run = answer(close(coach, id, { requestKey }));
      await waiting(ON_THE_KEY);
      await first.query(commits ? 'commit' : 'rollback');
      expect(await run).toEqual(commits ? reused(other) : { value: expect.objectContaining({ created: true, draftId: id }) });
      expect([(await outcomeRows(id)).length, (await auditRows(id)).length]).toEqual(commits ? [0, 0] : [1, 1]);
    } finally {
      await first.end();
    }
  });

  describe('someone who no longer may, once the wait is over', () => {
    const leaving = actor(LEAVING, GYM, 'coach');
    const seat = (active: boolean) => sql('update pilot.organization_memberships set active_flag = $2 where account_id = $1', [LEAVING, active]);
    afterEach(() => seat(true));

    test.each([['nothing was stored', false], ['the list was closed meanwhile', true]])('a seat that ends while the close waits for the draft, and %s: not found', async (_name, closedMeanwhile) => {
      const id = await listFor();
      let run: Promise<Answer> | undefined;
      await whileHeld(id, async (holder) => {
        run = answer(close(leaving, id));
        await waiting(ON_THE_DRAFT);
        await seat(false);
        if (closedMeanwhile) {
          await holder.query(
            `insert into pilot.improvement_drafts (organization_id, draft_id, row_kind, athlete_id, created_by_account_id, outcome, closed_as)
             values ($1, $2::uuid, 'outcome', $3, $4, 'closed', 'none')`, [GYM, id, ATHLETE, COACH]);
        }
      });
      expect(await run).toEqual(HIDDEN);
      expect([(await outcomeRows(id)).length, (await auditRows(id)).length]).toEqual([closedMeanwhile ? 1 : 0, 0]);
    });

    // The table asks for the seat before the insert waits for the key.
    test.each([['saved: the other list is not named', true], ['undone: nothing is written', false]])(
      'a seat that ends while the close waits for its key, the other request then %s', async (_name, commits) => {
        const [id, other] = [await listFor(), await listFor()];
        const requestKey = `seat-${randomUUID()}`;
        const first = await connect();
        try {
          await first.query('begin');
          await first.query(
            `insert into pilot.improvement_drafts (organization_id, draft_id, row_kind, athlete_id, created_by_account_id, request_key, outcome, closed_as)
             values ($1, $2::uuid, 'outcome', $3, $4, $5, 'closed', 'none')`, [GYM, other, ATHLETE, COACH, requestKey]);
          const run = answer(close(leaving, id, { requestKey }));
          await waiting(ON_THE_KEY);
          await seat(false);
          await first.query(commits ? 'commit' : 'rollback');
          expect(await run).toEqual(HIDDEN);
        } finally {
          await first.end();
        }
        expect([await outcomeRows(id), await auditRows(id)]).toEqual([[], []]);
      },
    );

    test('a key whose list goes before it is answered is free again: try again, and the same request then closes the list', async () => {
      await addAthlete('ath-oc-freed');
      const [id, other] = [await listFor(), await listFor('ath-oc-freed')];
      const requestKey = `freed-${randomUUID()}`;
      const [first, between] = [await connect(), await connect()];
      try {
        await first.query('begin');
        await first.query(
          `insert into pilot.improvement_drafts (organization_id, draft_id, row_kind, athlete_id, created_by_account_id, request_key, outcome, closed_as)
           values ($1, $2::uuid, 'outcome', 'ath-oc-freed', $3, $4, 'closed', 'none')`, [GYM, other, COACH, requestKey]);
        const run = answer(close(coach, id, { requestKey }));
        await waiting(ON_THE_KEY);
        // Next in line for the table, which the close lets go of when it finds the key taken. Waiting for the draft's row is not
        // enough: a row goes to whoever asks first once it is free, and that can be the close again.
        await between.query('begin');
        const turn = between.query('lock table pilot.improvement_drafts in access exclusive mode');
        await waiting('lock table pilot.improvement_drafts%');
        await first.query('commit');
        await turn;
        await between.query(`delete from pilot.athletes where organization_id = $1 and athlete_id = 'ath-oc-freed'`, [GYM]);
        await between.query('commit');
        expect(await run).toEqual(TRY_AGAIN);
        expect([await outcomeRows(id), await auditRows(id)]).toEqual([[], []]);
        expect(await close(coach, id, { requestKey })).toEqual(expect.objectContaining({ created: true }));
      } finally {
        await first.end();
        await between.end();
      }
    });

    test('a seat the app itself ends, holding the account the insert waits for: not found, and nothing is written', async () => {
      const id = await listFor();
      const { upsertOrganizationMembership } = await import('./auth');
      const gate = await connect();
      try {
        // The app locks the account, then changes the seat: held here between the two.
        await gate.query('begin');
        await gate.query('select 1 from pilot.organization_memberships where account_id = $1 for update', [ENDED]);
        const ending = upsertOrganizationMembership(ENDED, GYM, 'coach', false);
        await waiting('%organization_memberships%');
        const run = answer(close(actor(ENDED, GYM, 'coach'), id));
        await waiting(ON_THE_KEY);
        await gate.query('commit');
        await ending;
        expect(await run).toEqual(HIDDEN);
      } finally {
        await gate.end();
      }
      expect([await outcomeRows(id), await auditRows(id)]).toEqual([[], []]);
    });

    test('a seat or an athlete that goes after access was last asked is refused by the table, with the same answer', async () => {
      const real = access.assertActorCanAccessAthlete;
      await addAthlete('ath-oc-late');
      for (const [who, athlete, goes] of [
        [leaving, ATHLETE, () => seat(false)],
        [coach, 'ath-oc-late', () => sql('update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2', [GYM, 'ath-oc-late'])],
      ] as const) {
        const id = await listFor(athlete);
        let asked = 0;
        jest.spyOn(access, 'assertActorCanAccessAthlete').mockImplementation(async (...args) => {
          await real(...args);
          asked += 1;
          if (asked === 2) await goes();
        });
        expect([athlete, await answer(close(who, id))]).toEqual([athlete, HIDDEN]);
        expect([asked, await outcomeRows(id), await auditRows(id)]).toEqual([2, [], []]);
        jest.restoreAllMocks();
      }
    });
  });

  test('a draft held for longer than two seconds: nothing is written, and the same request then closes it', async () => {
    const id = await listFor();
    const sent = request(id);
    await whileHeld(id, async () => {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise((resolve) => { timer = setTimeout(() => resolve('still waiting after 5 seconds'), 5_000); });
      expect(await Promise.race([answer(outcomes.closeImprovementDraft(coach, sent)), late])).toEqual(TRY_AGAIN);
      clearTimeout(timer);
    });
    expect(await outcomeRows(id)).toEqual([]);
    expect(await outcomes.closeImprovementDraft(coach, sent)).toEqual(expect.objectContaining({ created: true }));
  });

  test('asks for no second connection while it holds one: it closes, and answers a key already used, on the last one the app has', async () => {
    const [id, other, requestKey] = [await listFor(), await listFor(), `last-${randomUUID()}`];
    await close(coach, other, { requestKey });
    const soon = (what: string, ms: number) => new Promise<string>((resolve) => { setTimeout(() => resolve(what), ms).unref(); });
    let giveBack: () => void = () => {};
    const held = new Promise<void>((resolve) => { giveBack = resolve; });
    const holders: Promise<void>[] = [];
    const hold = () => new Promise<void>((taken, failed) => { holders.push(pilotDb.withTransaction(async () => { taken(); await held; }).catch(failed)); });
    let closing: Promise<Row> | undefined;
    try {
      // db.ts gives the app ten. Nine are taken here; then the tenth too, to see that there is no eleventh.
      for (let n = 0; n < 9; n += 1) await hold();
      closing = answer(close(coach, id));
      expect(await Promise.race([closing, soon('waits for a second connection', 5_000)])).toEqual({ value: expect.objectContaining({ created: true, draftId: id }) });
      closing = answer(close(coach, await listFor(), { requestKey }));
      expect(await Promise.race([closing, soon('waits for a second connection', 5_000)])).toEqual(reused(other));
      await hold();
      closing = answer(close(coach, id));
      expect(await Promise.race([closing, soon('waits', 300)])).toBe('waits');
    } finally {
      giveBack();
      await Promise.all([...holders, closing]);
    }
  });

  test('a deadlock the database settles against the close: nothing is written, and it is told to try again', async () => {
    const id = await listFor();
    const other = await connect();
    try {
      await other.query(`set deadlock_timeout = '30s'`);
      await other.query('begin');
      await other.query('select 1 from pilot.athletes where organization_id = $1 and athlete_id = $2 for update', [GYM, ATHLETE]);
      const run = answer(close(coach, id));
      await waiting(ON_THE_KEY);
      const taken = other.query('select 1 from pilot.improvement_drafts where row_id = $1::uuid for update', [id]);
      expect(await run).toEqual(TRY_AGAIN);
      await taken;
      await other.query('rollback');
    } finally {
      await other.end();
    }
    expect([await outcomeRows(id), await auditRows(id)]).toEqual([[], []]);
  });
});

describe('the final purge', () => {
  const token = expect.stringMatching(/^anon_[0-9a-f-]{36}$/);
  const COMPLETED = expect.objectContaining({ event: 'retention.cleanup.completed', blocked: 0, athletes: 1 });
  const leavesNothing = async (athlete: string, id: string, rows: number) => {
    expect(await tablesNaming(athlete)).toEqual([]);
    expect(await sql('select distinct athlete_id, request_key, limit_rows from pilot.improvement_drafts where draft_id = $1::uuid', [id]))
      .toEqual([{ athlete_id: token, request_key: null, limit_rows: null }]);
    expect((await sql('select 1 from pilot.improvement_drafts where draft_id = $1::uuid', [id])).length).toBe(rows);
  };

  test('a closed list: no table names the athlete, and nothing its audit row holds leads back to them', async () => {
    const athlete = 'ath-oc-purged';
    await addAthlete(athlete);
    const [gap, limit] = ['gap-oc-purged', randomUUID()];
    await addGap(gap, athlete);
    const id = await listFor(athlete, { gap_id: gap, limit_rows: { ...LIMITS, supervision: limit } });
    const sent = request(id);
    const closed = await outcomes.closeImprovementDraft(coach, sent);
    // The close's exact time, as every table writes it: a kept row with it would lead to whatever else was written then.
    const [{ time }] = await sql(`select to_jsonb(created_at) #>> '{}' as time from pilot.improvement_drafts where row_id = $1::uuid`, [closed.outcomeId]);
    const named = async () => {
      const found: Record<string, string[]> = {};
      for (const [what, text] of Object.entries({ athlete, draft: id, outcome: closed.outcomeId, key: sent.requestKey, gap, limit, time: time as string })) found[what] = await tablesNaming(text);
      return found;
    };
    expect(await named()).toEqual({
      athlete: ['athletes', 'improvement_drafts', 'progression_gaps'], draft: ['audit_events', 'improvement_drafts', 'shadow_events'], outcome: ['improvement_drafts'],
      key: ['improvement_drafts'], gap: ['improvement_drafts', 'progression_gaps'], limit: ['improvement_drafts'],
      time: ['audit_events', 'improvement_drafts', 'shadow_events', 'shadow_telemetry_events'],
    });
    const events = await auditRows(id);

    await deletedLongAgo(athlete);
    expect(await purge()).toEqual(COMPLETED);
    await leavesNothing(athlete, id, 2);
    // The rows that stay name a person on the staff, the gym, the draft and the way; the draft names a token.
    expect(await named()).toEqual({
      athlete: [], draft: ['audit_events', 'improvement_drafts', 'shadow_events'], outcome: ['improvement_drafts'], key: [], gap: [], limit: [],
      time: ['audit_events', 'shadow_events', 'shadow_telemetry_events'],
    });
    expect(await auditRows(id)).toEqual(events);
  });

  /** Runs `then` when access has been asked for the first time, as if the athlete's deletion and purge came right after. */
  function afterAccessIsAsked(then: () => Promise<void>) {
    let first = true;
    jest.spyOn(access, 'assertActorCanAccessAthlete').mockImplementation(async () => {
      if (!first) return;
      first = false;
      await then();
    });
  }

  test('the purge first, with the athlete in hand but not yet the draft: the close is refused without waiting, and the purge completes', async () => {
    const athlete = 'ath-oc-first';
    await addAthlete(athlete);
    const id = await listFor(athlete);
    await sql(`insert into pilot.accounts (account_id, role, organization_id, athlete_id, auth_provider) values ('acct-oc-first', 'athlete', $1, $2, 'microsoft')`, [GYM, athlete]);
    const holder = await connect();
    try {
      await holder.query('begin');
      await holder.query(`select 1 from pilot.accounts where account_id = 'acct-oc-first' for update`);
      let run: Promise<Row> | undefined;
      afterAccessIsAsked(async () => {
        await deletedLongAgo(athlete);
        run = purge();
        await waiting('%from pilot.accounts%for update%');
      });
      // Access answers yes each time here, so it is the table that refuses.
      expect(await answer(close(coach, id))).toEqual(HIDDEN);
      await holder.query('commit');
      expect(await run).toEqual(COMPLETED);
    } finally {
      await holder.end();
    }
    await leavesNothing(athlete, id, 1);
  });

  test.each<[string, string, boolean, string | null]>([
    ['an open list', 'ath-oc-open', false, null], ['a list that was already closed', 'ath-oc-closed', true, null],
    ['an open list, and the purge is ended while the close waits', 'ath-oc-stopped', false, 'pg_cancel_backend'],
    ['an open list, and the purge loses its connection while the close waits', 'ath-oc-cut', false, 'pg_terminate_backend'],
  ])('the purge first, with the draft in hand, and %s: the close waits, then finds nothing it may close', async (_name, athlete, closedBefore, end) => {
    await addAthlete(athlete);
    const id = await listFor(athlete);
    if (closedBefore) await close(coach, id);
    await addGap(`gap-${athlete}`, athlete);
    const holder = await connect();
    try {
      // The purge gives the draft its token, then deletes the athlete, which takes the gap: held here, it stops there.
      await holder.query('begin');
      await holder.query('select 1 from pilot.progression_gaps where gap_id = $1 for update', [`gap-${athlete}`]);
      let run: Promise<Row> | undefined;
      afterAccessIsAsked(async () => {
        await deletedLongAgo(athlete);
        run = purge();
        await waiting('%delete from pilot.athletes%');
      });
      const closing = answer(close(coach, id));
      await waiting(ON_THE_DRAFT);
      if (end) await sql(`select ${end}(pid) from pg_stat_activity where datname = $1 and wait_event_type = 'Lock' and query like '%delete from pilot.athletes%'`, [DB_NAME]);
      else await holder.query('commit');
      expect(await closing).toEqual(HIDDEN);
      if (end) {
        expect(await run).not.toEqual(COMPLETED);
        await holder.query('commit');
        expect(await outcomeRows(id)).toEqual([]);
        expect(await purge()).toEqual(COMPLETED);
      } else expect(await run).toEqual(COMPLETED);
    } finally {
      await holder.end();
    }
    await leavesNothing(athlete, id, closedBefore ? 2 : 1);
  });

  test.each<[string, string, string | null, Row]>([
    ['and completes', 'ath-oc-third', null, {}],
    ['is ended by the database while it waits, and completes when it is run again', 'ath-oc-ended', 'pg_cancel_backend', { event: 'retention.cleanup.incomplete', blocked: 1, athletes: 0 }],
    ['loses its connection while it waits, and completes when it is run again', 'ath-oc-lost', 'pg_terminate_backend', { ended: expect.stringMatching(/terminat/i) }],
  ])(
    'the close first: the purge waits for it %s', async (_name, athlete, end, first) => {
      await addAthlete(athlete);
      const id = await listFor(athlete);
      const real = audit.writePilotAuditEvent;
      let run: Promise<Row> | undefined;
      // The close has its row and its locks when it writes its audit row.
      jest.spyOn(audit, 'writePilotAuditEvent').mockImplementationOnce(async (...args) => {
        await real(...args);
        await deletedLongAgo(athlete);
        run = purge();
        await waiting('%from pilot.athletes%for update%');
        if (!end) return;
        await sql(`select ${end}(pid) from pg_stat_activity where datname = $1 and wait_event_type = 'Lock' and query like '%from pilot.athletes%for update%'`, [DB_NAME]);
        await run;
      });
      expect(await close(coach, id)).toEqual(expect.objectContaining({ created: true, draftId: id }));
      if (end) {
        expect(await run).toEqual(expect.objectContaining(first));
        expect(await sql('select distinct athlete_id from pilot.improvement_drafts where draft_id = $1::uuid', [id])).toEqual([{ athlete_id: athlete }]);
        expect(await purge()).toEqual(COMPLETED);
      } else {
        expect(await run).toEqual(COMPLETED);
      }
      await leavesNothing(athlete, id, 2);
    },
  );
});
