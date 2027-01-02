// Real PostgreSQL proof for slice 12's writer and read (improvementDrafts.ts; SHADOW_IMPROVE_DESIGN.md 7.2; App
// Overwatch's GO 8252841291 items 14 to 16 on #3005), over the full schema, with the real loaders behind it:
//
//   - who: the platform owner, a parent, an athlete, another gym's coach, a coach whose seat has ended and a deleted
//     athlete are refused, and nothing is written;
//   - the first row: its columns, the list as stored (the gather's, from fixed key names), every limit's row in force
//     from the same reading, the contact level in each order, a step typed in words marked without its words, a limit
//     past named without its row id, one audit row that names the draft and not the athlete; a stopped list writes
//     nothing; a gap of another athlete is not found; the table's byte count is the only measure of the cap;
//   - a repeat: the stored draft, even after a limit changed, with no second gather, row or audit row; the same key
//     with another request is a conflict naming the draft; two requests with one key at once write one row;
//   - the read: its fields, each option's name from its version now, and one answer for every refusal.
//
// Spins up the disposable local-only embedded Postgres the other suites use. It NEVER connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

import type { ActorIdentity } from './access';
import type { GatherResult } from './improvementGather';
import type { ImprovementDraftRequest } from './improvementDrafts';

jest.setTimeout(300_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-improvement-drafts-writer-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const GOLDEN = path.resolve(__dirname, '../../../../../research/sim/golden/improvement_gather.json');
const TEST_DB_NAME = 'ppbf_test_improvement_drafts_writer';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const GYM_A = 'org-dr-a';
const GYM_B = 'org-dr-b';
const COACH_A = 'acct-dr-coach-a';
const ADMIN_A = 'acct-dr-admin-a';
const LAPSED_A = 'acct-dr-lapsed-a';
const COACH_B = 'acct-dr-coach-b';
const PARENT_A = 'acct-dr-parent-a';
const LOGIN_A = 'acct-dr-athlete-a';
const OFF_A = 'acct-dr-off-a';
const DELETED_A = 'acct-dr-deleted-a';
const SEATED_A = 'acct-dr-seated-athlete-a';
const LATE_COACH = 'acct-dr-late-coach-a';
const LATE = 'ath-dr-late';
const OWNER = 'acct-dr-owner';
const ADULT = 'ath-dr-adult';
const MINOR = 'ath-dr-minor';
const UNSET = 'ath-dr-unset';
const CHANGES = 'ath-dr-changes';
const GONE = 'ath-dr-gone';
const KEY = 'bk_dr_jab';
const OTHER_KEY = 'bk_dr_hook';
const CODE = 'SK-DR-01';
const GAP = 'gap-dr-adult';
const MINOR_GAP = 'gap-dr-minor';
const WORDS_KEYS = /"(name|words|freeText|condition_text|stopRules|universalStopRules|coachSet|limitId|limit_id|cap_id)"/;

const actor = (accountId: string, organizationId: string, role: ActorIdentity['role'], athleteId: string | null = null): ActorIdentity => ({
  accountId, organizationId, role, athleteId,
});
const coachA = actor(COACH_A, GYM_A, 'coach');
const adminA = actor(ADMIN_A, GYM_A, 'organization_admin');

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;
let pilotDb: typeof import('./db');
let drafts: typeof import('./improvementDrafts');
let loader: typeof import('./improvementGatherLoader');
let minorRows: Record<string, string>;

const connectionStringFor = (database: string) => `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}`;
const sql = (text: string, params: unknown[] = []) => db.query(text, params);

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address && typeof address === 'object') {
        const { port } = address;
        server.close(() => resolve(port));
        return;
      }
      server.close(() => reject(new Error('Could not determine a free port')));
    });
  });
}

async function seat(accountId: string, role: string, org: string, active = true) {
  await sql(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`, [accountId, role, org]);
  if (['coach', 'organization_admin'].includes(role)) {
    await sql(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, $4)`, [accountId, org, role, active]);
  }
}

async function athlete(org: string, athleteId: string, dob: string, deleted = false) {
  await sql(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id,
       created_at, updated_at, deleted_at)
     values ($1, $2, 'Test Athlete', $3, 'youth-60', 'active', 'Guardian', true, $4, now(), now(), $5)`,
    [org, athleteId, dob, org === GYM_A ? COACH_A : COACH_B, deleted ? new Date() : null],
  );
}

async function limit(athleteId: string, type: string, valueNumber: number | null, valueText: string | null, unit: string): Promise<string> {
  const { rows } = await sql(
    `insert into pilot.athlete_minor_limits (organization_id, limit_id, athlete_id, limit_type, value_number, value_text, unit, note, set_by_account_id, set_by_role)
     values ($1, gen_random_uuid(), $2, $3, $4, $5, $6, '', $7, 'coach') returning limit_id::text as id`,
    [GYM_A, athleteId, type, valueNumber, valueText, unit, COACH_A],
  );
  return rows[0].id;
}

/** A library drill version whose own contact level is light technical, with A at none and B at conditioned. */
async function drill(org: string, drillId: string) {
  await sql(
    `insert into pilot.drill_library
       (organization_id, drill_id, lineage_id, version, name, discipline, category, difficulty, skill_id, contact_level,
        target_behavior, purpose, standard_setup, execution, what_good_looks_like, what_bad_looks_like, active)
     values ($1, $2, $2, 1, 'Jab on the line', 'boxing', 'offense', 'beginner', $3, 'light_technical', 'T.', 'P.', 'S.', 'E.', 'G.', 'B.', true)`,
    [org, drillId, CODE],
  );
  for (const [level, contact] of [['A', 'none'], ['B', 'conditioned']]) {
    await sql(
      `insert into pilot.drill_scale_levels (organization_id, scale_id, drill_id, scale_level, is_starting_point, demand_description, contact_level)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [org, `scl_${drillId}_${level}`, drillId, level, level === 'B', `Level ${level}.`, contact],
    );
  }
  await sql(
    `insert into pilot.drill_stop_rules (organization_id, stop_rule_id, drill_id, ordinal, condition_text, scope, rule_kind)
     values ($1, $2 || '-stop-1', $2, 1, 'Stop when the guard drops.', 'universal', 'safety')`,
    [org, drillId],
  );
  await sql(
    `insert into pilot.drill_cues (organization_id, cue_id, drill_id, cue_text, cue_family, focus_type, evidence_note, source_ref)
     values ($1, $2 || '-cue-1', $2, 'Hands home after the punch', 'guard', 'external', 'note', 'test')`,
    [org, drillId],
  );
}

beforeAll(async () => {
  PG_PORT = await freePort();
  serverProcess = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderrOutput = '';
  serverProcess.stderr.on('data', (chunk) => { stderrOutput += chunk.toString(); });
  await new Promise<void>((resolve, reject) => {
    const lines = readline.createInterface({ input: serverProcess.stdout });
    const timer = setTimeout(() => {
      lines.close();
      reject(new Error(`Embedded Postgres did not become ready in time. stderr:\n${stderrOutput}`));
    }, 120_000);
    lines.on('line', (line) => {
      if (line.includes('EMBEDDED_PG_READY')) {
        clearTimeout(timer);
        lines.close();
        resolve();
      }
    });
    serverProcess.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Embedded Postgres exited early (code ${code}). stderr:\n${stderrOutput}`));
    });
  });
  serverProcess.stdout.resume();

  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  const applyFullSchema = helper.applyFullSchema as (c: Client, opts?: { infraDir?: string }) => Promise<unknown>;
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${TEST_DB_NAME}`);
  await admin.query(`create database ${TEST_DB_NAME}`);
  await admin.end();
  db = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await db.connect();
  await applyFullSchema(db, { infraDir: INFRA_DIR });

  for (const org of [GYM_A, GYM_B]) {
    await sql(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [org]);
    await sql(`insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model) values ($1, 'boxing', 'Boxing', 'striking', 'head_impact')`, [org]);
  }
  await seat(COACH_A, 'coach', GYM_A);
  await seat(ADMIN_A, 'organization_admin', GYM_A);
  await seat(LAPSED_A, 'coach', GYM_A, false);
  await seat(COACH_B, 'coach', GYM_B);
  await seat(PARENT_A, 'parent', GYM_A);
  await seat(LOGIN_A, 'athlete', GYM_A);
  await seat(LATE_COACH, 'coach', GYM_A);
  // Seats in force here whose account is switched off, or deleted, and an athlete's own seat: only the gate's own
  // query refuses these on the read, so they test it.
  await seat(OFF_A, 'coach', GYM_A);
  await sql('update pilot.accounts set active_flag = false where account_id = $1', [OFF_A]);
  await seat(DELETED_A, 'coach', GYM_A);
  await sql('update pilot.accounts set deleted_at = now() where account_id = $1', [DELETED_A]);
  await seat(SEATED_A, 'athlete', GYM_A);
  await sql(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'athlete', true)`, [SEATED_A, GYM_A]);
  await athlete(GYM_A, ADULT, '1990-01-01');
  await athlete(GYM_A, MINOR, '2012-04-03');
  await athlete(GYM_A, UNSET, '2012-04-03');
  await athlete(GYM_A, GONE, '1990-01-01', true);
  await athlete(GYM_A, LATE, '1990-01-01');
  await athlete(GYM_B, ADULT, '1990-01-01');
  minorRows = {
    heat_exposure_minutes_per_session: await limit(MINOR, 'heat_exposure_minutes_per_session', 20, null, 'minutes'),
    weight_cut_max_percent_body_weight: await limit(MINOR, 'weight_cut_max_percent_body_weight', 2, null, 'percent_body_weight'),
    supervision: await limit(MINOR, 'supervision', null, 'Made-up supervision words', 'text'),
  };
  const cap = await sql(
    `insert into pilot.athlete_contact_caps (organization_id, cap_id, athlete_id, highest_allowed_stage, max_hard_open_sessions_per_7_days, note, set_by_account_id, set_by_role)
     values ($1, gen_random_uuid(), $2, 'light_technical', 2, '', $3, 'coach') returning cap_id::text as id`,
    [GYM_A, MINOR, COACH_A],
  );
  minorRows.highest_allowed_stage = cap.rows[0].id;
  minorRows.max_hard_open_sessions_per_7_days = cap.rows[0].id;
  for (const [org, coach] of [[GYM_A, COACH_A], [GYM_B, COACH_B]]) {
    for (const key of [KEY, OTHER_KEY]) {
      await sql(`insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id) values ($1, $2, 'Jab returns home', $3, $4)`,
        [org, key, CODE, coach]);
    }
    await drill(org, 'jab');
  }
  // A workout with a step on jab at A and a step typed in words.
  await sql(
    `insert into pilot.workout_templates (organization_id, template_id, lineage_id, version, name, session_type, duration_minutes, intent)
     values ($1, 't-pads', 't-pads', 1, 'Pad rounds', 'technical', 30, 'intent')`, [GYM_A],
  );
  for (const [ordinal, drillId, words, level] of [[1, 'jab', null, 'A'], [2, null, 'Skip rope', null]]) {
    await sql(
      `insert into pilot.workout_template_items (organization_id, item_id, template_id, ordinal, block, drill_id, free_text_drill, scale_level, contact_level)
       values ($1, $2, 't-pads', $3, 'main', $4, $5, $6, 'none')`, [GYM_A, `t-pads-${ordinal}`, ordinal, drillId, words, level],
    );
  }
  for (const [gap, athleteId] of [[GAP, ADULT], [MINOR_GAP, MINOR]]) {
    await sql(
      `insert into pilot.progression_gaps (gap_id, organization_id, athlete_id, coach_account_id, gap_type, gap_description, detected_from)
       values ($1, $2, $3, $4, 'technique', 'Fixture gap', 'coach_observation')`, [gap, GYM_A, athleteId, COACH_A],
    );
  }

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(TEST_DB_NAME);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  pilotDb = await import('./db');
  loader = await import('./improvementGatherLoader');
  drafts = await import('./improvementDrafts');
});

afterAll(async () => {
  await pilotDb?.closePool().catch(() => {});
  await db?.end().catch(() => {});
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 15_000);
    timer.unref();
    serverProcess.once('exit', () => { clearTimeout(timer); resolve(); });
    serverProcess.kill('SIGTERM');
  });
  await fsp.rm(DATA_DIR, { recursive: true, force: true }).catch(() => {});
});

afterEach(() => jest.restoreAllMocks());

const usual = (over: Partial<ImprovementDraftRequest> = {}): ImprovementDraftRequest => ({
  athleteId: ADULT, target: { kind: 'behaviour', behaviourKey: KEY }, harderThan: null, gapId: null, requestKey: `rk-${randomUUID()}`, ...over,
});
const ask = (who: ActorIdentity, over: Partial<ImprovementDraftRequest> = {}) => drafts.askImprovementDraft(who, usual(over));
const listedDraft = async (who: ActorIdentity, over: Partial<ImprovementDraftRequest> = {}) => {
  const asked = await ask(who, over);
  if (asked.kind !== 'listed') throw new Error(`not listed: ${JSON.stringify(asked)}`);
  return asked;
};
const rowsOf = async (athleteId: string, org = GYM_A) => (await sql(
  'select * from pilot.improvement_drafts where organization_id = $1 and athlete_id = $2 order by created_at, row_id', [org, athleteId],
)).rows;
const auditOf = async (draftId: string) => (await sql(
  `select event_type, actor_account_id, actor_role, organization_id, entity_type, entity_id, details from pilot.audit_events
    where entity_type = 'improvement_draft' and entity_id = $1`, [draftId],
)).rows;
const auditCount = async () => Number((await sql(`select count(*) from pilot.audit_events where entity_type = 'improvement_draft'`)).rows[0].count);
const refusal = async (run: Promise<unknown>) => run.then(() => null, (error: { status?: number; code?: string; message?: string }) => (
  { status: error.status, code: error.code, message: error.message }));
const NOT_PERMITTED = { status: 403, code: 'IMPROVEMENT_DRAFT_NOT_PERMITTED', message: 'This account may not ask for options for this athlete.' };
const HIDDEN = { status: 404, code: 'IMPROVEMENT_DRAFT_NOT_FOUND', message: 'That list of options was not found.' };
type Stored = { options: Array<Record<string, any>>; pastALimit: Array<Record<string, any>> }; // eslint-disable-line @typescript-eslint/no-explicit-any
const option = (list: Stored, kind: string, lineage: string, level: string | null) => [...list.options, ...list.pastALimit]
  .find((o) => o.identity.kind === kind && o.identity.lineage === lineage && o.identity.demandLevel === level);

describe('who may ask', () => {
  test.each([
    ['the platform owner', actor(OWNER, GYM_A, 'platform_owner'), ADULT],
    ['a parent', actor(PARENT_A, GYM_A, 'parent'), ADULT],
    ['an athlete, for themselves', actor(LOGIN_A, GYM_A, 'athlete', ADULT), ADULT],
    ["another gym's coach, for this gym's athlete", actor(COACH_B, GYM_B, 'coach'), MINOR],
    ['a coach whose seat here has ended', actor(LAPSED_A, GYM_A, 'coach'), ADULT],
    ['a coach, for a deleted athlete', coachA, GONE],
    ['a staff account signed in under a role that is not staff', actor(COACH_A, GYM_A, 'board'), ADULT],
    ['an account signed in to this gym whose staff seat is in another', actor(COACH_B, GYM_A, 'coach'), ADULT],
    ['a coach whose account is switched off', actor(OFF_A, GYM_A, 'coach'), ADULT],
    ['a coach whose account is deleted', actor(DELETED_A, GYM_A, 'coach'), ADULT],
    ["a coach's claim over an athlete's own seat", actor(SEATED_A, GYM_A, 'coach', ADULT), ADULT],
  ])('%s: refused before anything is read, and nothing is written', async (_label, who, athleteId) => {
    const before = await auditCount();
    const gathered = jest.spyOn(loader, 'loadImprovementGatherWithLimits');
    expect(await refusal(ask(who, { athleteId }))).toEqual(NOT_PERMITTED);
    expect(gathered).not.toHaveBeenCalled();
    expect(await rowsOf(athleteId, who.organizationId)).toEqual([]);
    expect(await auditCount()).toBe(before);
  });

  test("gym B's coach, with an athlete id gym A also holds, gets a draft in gym B that gym A cannot read or repeat", async () => {
    const request = usual();
    const asked = await drafts.askImprovementDraft(actor(COACH_B, GYM_B, 'coach'), request);
    if (asked.kind !== 'listed') throw new Error('not listed');
    expect((await rowsOf(ADULT, GYM_B)).map((row) => row.row_id)).toEqual([asked.draft.draftId]);
    expect((await rowsOf(ADULT, GYM_A)).map((row) => row.row_id)).not.toContain(asked.draft.draftId);
    // Gym A's coach reaches an athlete of the same id in gym A, but not gym B's list.
    expect(await refusal(drafts.readImprovementDraft(coachA, asked.draft.draftId))).toEqual(HIDDEN);
    // A request key is a gym's own: the same key in gym A makes gym A's own draft.
    const mine = await drafts.askImprovementDraft(coachA, request);
    expect(mine).toEqual({ kind: 'listed', created: true, draft: expect.objectContaining({ athleteId: ADULT }) });
    expect(mine.kind === 'listed' && mine.draft.draftId).not.toBe(asked.draft.draftId);
  });
});

describe('the first row', () => {
  test('its columns: the list the gather gives, from fixed key names, every limit row in force, and one audit row naming the draft', async () => {
    const request = usual({ athleteId: MINOR, gapId: MINOR_GAP });
    const asked = await drafts.askImprovementDraft(adminA, request);
    if (asked.kind !== 'listed') throw new Error('not listed');
    const gathered = await loader.loadImprovementGather(adminA, MINOR, request);
    if (gathered.kind !== 'listed') throw new Error('not listed');
    const [row] = (await sql('select *, pilot.improvement_drafts_gym_day(now()) as today from pilot.improvement_drafts where row_id = $1', [asked.draft.draftId])).rows;
    expect(row).toMatchObject({
      organization_id: GYM_A, draft_id: row.row_id, row_kind: 'asked', athlete_id: MINOR, created_by_account_id: ADMIN_A, request_key: request.requestKey,
      target_kind: 'behaviour', behaviour_key: KEY, gap_id: MINOR_GAP, harder_lineage: null, harder_version: null, harder_level: null,
      algorithm_version: drafts.IMPROVEMENT_DRAFT_ALGORITHM_VERSION, ordering: 'unordered', limit_rows: minorRows, outcome: null, deidentified_at: null,
    });
    expect(row.asked_on).toEqual(row.today);
    expect(row.target_chosen_on).toEqual(row.today);
    expect(row.list).toEqual(drafts.storedList(gathered));
    expect(asked).toEqual({ kind: 'listed', created: true, draft: expect.objectContaining({ draftId: row.row_id, limitRows: minorRows, list: row.list }) });
    expect(await auditOf(row.row_id)).toEqual([{
      event_type: 'create', actor_account_id: ADMIN_A, actor_role: 'organization_admin', organization_id: GYM_A, entity_type: 'improvement_draft',
      entity_id: row.row_id, details: { target_kind: 'behaviour', algorithm_version: drafts.IMPROVEMENT_DRAFT_ALGORITHM_VERSION },
    }]);
    const audit = JSON.stringify(await auditOf(row.row_id));
    for (const named of [MINOR, MINOR_GAP, request.requestKey, ...Object.values(minorRows)]) expect([named, audit.includes(named)]).toEqual([named, false]);
  });

  test("the contact level in each order: the drill's above level A's, and level B's above the drill's", async () => {
    const asked = await listedDraft(coachA);
    const list = asked.draft.list as Stored;
    expect(option(list, 'drill', 'jab', 'A')?.limits.contactLevel).toBe('light_technical');
    expect(option(list, 'drill', 'jab', 'B')?.limits.contactLevel).toBe('conditioned');
  });

  test('no words: a step typed in words is marked, and no name, stop rule, coach-set words or limit row id is stored', async () => {
    const asked = await listedDraft(coachA, { athleteId: MINOR });
    const list = asked.draft.list as Stored;
    expect(option(list, 'workout', 't-pads', null)?.workout.steps).toEqual([
      expect.objectContaining({ ordinal: 1, typed: false, drill: expect.objectContaining({ lineage: 'jab', demandLevel: 'A' }) }),
      { ordinal: 2, drill: null, typed: true },
    ]);
    const text = JSON.stringify((await sql('select list from pilot.improvement_drafts where row_id = $1', [asked.draft.draftId])).rows[0].list);
    expect(text).not.toMatch(WORDS_KEYS);
    for (const words of ['Skip rope', 'Pad rounds', 'Jab on the line', 'Stop when the guard drops.', 'Made-up supervision words', ...Object.values(minorRows)]) {
      expect([words, text.includes(words)]).toEqual([words, false]);
    }
    // Past the cap (B is conditioned): named by the limit, with its own value, and no row id.
    expect(list.pastALimit.map((o) => o.key)).toContain(option(list, 'drill', 'jab', 'B')?.key);
    expect(option(list, 'drill', 'jab', 'B')?.limits.pastLimits)
      .toEqual([{ limit: 'highest_allowed_stage', highestAllowedStage: 'light_technical', optionLevel: 'conditioned' }]);
  });

  test('a stopped list writes nothing, and says why', async () => {
    const before = await auditCount();
    const asked = await ask(coachA, { athleteId: UNSET });
    expect(asked).toEqual({ kind: 'stopped', stop: expect.objectContaining({ kind: 'stopped', reason: 'limits_not_set' }) });
    expect(await rowsOf(UNSET)).toEqual([]);
    expect(await auditCount()).toBe(before);
  });

  test("a gap of another athlete is not found and nothing is written; the athlete's own gap is stored", async () => {
    const before = (await rowsOf(ADULT)).length;
    expect(await refusal(ask(coachA, { gapId: MINOR_GAP }))).toEqual({ status: 404, code: 'GAP_NOT_FOUND', message: 'That gap was not found.' });
    expect((await rowsOf(ADULT)).length).toBe(before);
    expect((await listedDraft(coachA, { gapId: GAP })).draft.gapId).toBe(GAP);
  });

  test.each([
    ['the athlete is deleted', `update pilot.athletes set deleted_at = now() where organization_id = '${GYM_A}' and athlete_id = '${LATE}'`],
    ["the maker's seat ends", `update pilot.organization_memberships set active_flag = false where account_id = '${LATE_COACH}'`],
  ])('%s while the list is gathered: the table refuses the row, in words, and nothing is written', async (_label, change) => {
    const real = loader.loadImprovementGatherWithLimits;
    jest.spyOn(loader, 'loadImprovementGatherWithLimits').mockImplementation(async (...args) => {
      const gathered = await real(...args);
      await sql(change);
      return gathered;
    });
    const before = await auditCount();
    const rows = (await rowsOf(LATE)).length;
    try {
      expect(await refusal(ask(actor(LATE_COACH, GYM_A, 'coach'), { athleteId: LATE }))).toEqual(NOT_PERMITTED);
      expect((await rowsOf(LATE)).length).toBe(rows);
      expect(await auditCount()).toBe(before);
    } finally {
      await sql('update pilot.athletes set deleted_at = null where organization_id = $1 and athlete_id = $2', [GYM_A, LATE]);
      await sql('update pilot.organization_memberships set active_flag = true where account_id = $1', [LATE_COACH]);
    }
    // Positive control: with nothing changed, the same maker gets a list for the same athlete.
    jest.restoreAllMocks();
    expect((await ask(actor(LATE_COACH, GYM_A, 'coach'), { athleteId: LATE })).kind).toBe('listed');
  });

  test('a harder option this gym does not hold: the table refuses the row, in words, and nothing is written', async () => {
    // The gather is given a list made without that option, so the row reaches the table's own check.
    const real = await loader.loadImprovementGatherWithLimits(coachA, ADULT, usual());
    jest.spyOn(loader, 'loadImprovementGatherWithLimits').mockResolvedValue(real);
    const before = (await rowsOf(ADULT)).length;
    expect(await refusal(ask(coachA, { harderThan: { lineage: 'not-held', version: 1, demandLevel: 'A' } })))
      .toEqual({ status: 404, code: 'DRILL_NOT_FOUND', message: 'That drill was not found at that level.' });
    expect((await rowsOf(ADULT)).length).toBe(before);
  });

  test('a request key is 1 to 200 printable ASCII characters with no space, checked before anything is read', async () => {
    const spy = jest.spyOn(loader, 'loadImprovementGatherWithLimits');
    // Spaces, a tab, NUL, a letter outside ASCII and half a surrogate pair are refused, as are 201 characters.
    for (const requestKey of ['', '   ', '\t\n', 'k'.repeat(201), `${'k'.repeat(200)}\t`, `  ${'k'.repeat(200)} `, 'rk 1', ' rk', 'rk\u0000',
      'rk-é', 'rk-\ud800']) {
      expect([requestKey, await refusal(ask(coachA, { requestKey }))]).toEqual([requestKey, {
        status: 400, code: 'IMPROVEMENT_DRAFT_REQUEST_KEY', message: 'A request key of 1 to 200 printable ASCII characters, with no space, is required.',
      }]);
    }
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    // Positive control: 200 characters from the first printable one to the last.
    const widest = `!${randomUUID()}${'k'.repeat(162)}~`;
    expect(widest).toHaveLength(200);
    expect((await ask(coachA, { requestKey: widest })).kind).toBe('listed');
    expect((await sql('select count(*)::int as n from pilot.improvement_drafts where request_key = $1', [widest])).rows[0].n).toBe(1);
  });

  test('the cap is the table\'s count: a list under 1 MiB in JavaScript but over it as the database counts is refused in words', async () => {
    const real = await loader.loadImprovementGatherWithLimits(coachA, ADULT, usual());
    const big = (n: number) => ({ ...real.result, notes: Array.from({ length: n }, () => ({ note: 'earlier_work_names_no_option', count: 1 })) }) as GatherResult;
    // The database's text of jsonb puts a space after each ':' and ',', so it is longer than JavaScript's.
    const n = 20_000;
    const stored = JSON.stringify(drafts.storedList(big(n) as Extract<GatherResult, { kind: 'listed' }>));
    const counted = Number((await sql('select octet_length($1::jsonb::text) as n', [stored])).rows[0].n);
    expect([stored.length < 1_048_576, counted > 1_048_576]).toEqual([true, true]);
    jest.spyOn(loader, 'loadImprovementGatherWithLimits').mockResolvedValue({ ...real, result: big(n) });
    const before = (await rowsOf(ADULT)).length;
    expect(await refusal(ask(coachA))).toEqual({
      status: 400, code: 'IMPROVEMENT_DRAFT_LIST_TOO_LONG', message: 'This list is too long to keep. Ask for it again with a narrower target.',
    });
    expect((await rowsOf(ADULT)).length).toBe(before);
    // Positive control: under the count, the same writer keeps it.
    jest.spyOn(loader, 'loadImprovementGatherWithLimits').mockResolvedValue({ ...real, result: big(15_000) });
    expect((await ask(coachA)).kind).toBe('listed');
  });

  test('every listed case of the gather\'s golden file, stored as the writer stores it, is taken by the table', async () => {
    const cases = (JSON.parse(fs.readFileSync(GOLDEN, 'utf8')) as { cases: Array<{ id: string; expected: { kind?: string } }> }).cases
      .filter((c) => c.expected.kind === 'listed');
    expect(cases.length).toBeGreaterThan(30);
    await sql('begin');
    try {
      for (const { id, expected } of cases) {
        await sql('savepoint one');
        const taken = await sql(
          `insert into pilot.improvement_drafts (organization_id, row_id, draft_id, row_kind, athlete_id, created_by_account_id, limit_rows,
             target_kind, behaviour_key, algorithm_version, ordering, list)
           select $1, id, id, 'asked', $2, $3, $4::jsonb, 'behaviour', $5, 'improve-golden', 'unordered', $6::jsonb from gen_random_uuid() id`,
          [GYM_A, ADULT, COACH_A, JSON.stringify(minorRows), KEY, JSON.stringify(drafts.storedList(expected as Extract<GatherResult, { kind: 'listed' }>))],
        ).then(() => 'taken', (error: { constraint?: string }) => error.constraint ?? 'error');
        expect([id, taken]).toEqual([id, 'taken']);
        await sql('rollback to savepoint one');
      }
    } finally {
      await sql('rollback');
    }
  });
});

describe('a repeat', () => {
  test('the same request again: the stored draft, even after a limit changed, with no gather, row or audit row', async () => {
    const request = usual({ athleteId: MINOR });
    const first = await drafts.askImprovementDraft(coachA, request);
    if (first.kind !== 'listed') throw new Error('not listed');
    const changed = await limit(MINOR, 'heat_exposure_minutes_per_session', 15, null, 'minutes');
    const spy = jest.spyOn(loader, 'loadImprovementGatherWithLimits');
    const again = await drafts.askImprovementDraft(coachA, request);
    expect(again).toEqual({ ...first, created: false });
    expect(spy).not.toHaveBeenCalled();
    expect(again.kind === 'listed' && again.draft.limitRows.heat_exposure_minutes_per_session).toBe(minorRows.heat_exposure_minutes_per_session);
    expect((await sql('select count(*)::int as n from pilot.improvement_drafts where request_key = $1', [request.requestKey])).rows[0].n).toBe(1);
    expect(await auditOf(first.draft.draftId)).toHaveLength(1);
    // A new request reads the new limit.
    expect((await listedDraft(coachA, { athleteId: MINOR })).draft.limitRows.heat_exposure_minutes_per_session).toBe(changed);
    minorRows.heat_exposure_minutes_per_session = changed;
  });

  test.each([
    ['another athlete', { athleteId: MINOR }],
    ['another target', { target: { kind: 'behaviour' as const, behaviourKey: OTHER_KEY } }],
    ['energy', { target: { kind: 'energy' as const } }],
    ['a gap', { gapId: GAP }],
    ['a harder option', { harderThan: { lineage: 'jab', version: 1, demandLevel: 'A' as const } }],
  ])('the same key with %s: a conflict that names the stored draft, and nothing written', async (_label, over) => {
    const request = usual();
    const first = await drafts.askImprovementDraft(coachA, request);
    if (first.kind !== 'listed') throw new Error('not listed');
    const count = (await rowsOf(ADULT)).length + (await rowsOf(MINOR)).length;
    expect(await refusal(ask(coachA, { requestKey: request.requestKey, ...over })))
      .toEqual({ status: 409, code: 'IMPROVEMENT_DRAFT_REQUEST_KEY_REUSED', message: `This request was already used for another list of options (${first.draft.draftId}).` });
    expect((await rowsOf(ADULT)).length + (await rowsOf(MINOR)).length).toBe(count);
  });

  test.each([
    ['another lineage, at the same version and level', { lineage: 'hook', version: 1, demandLevel: 'A' as const }],
    ['another version only', { lineage: 'jab', version: 2, demandLevel: 'A' as const }],
    ['another level only', { lineage: 'jab', version: 1, demandLevel: 'B' as const }],
  ])('the same key with a harder option of %s: a conflict', async (_label, harderThan) => {
    const request = usual({ harderThan: { lineage: 'jab', version: 1, demandLevel: 'A' } });
    const first = await drafts.askImprovementDraft(coachA, request);
    if (first.kind !== 'listed') throw new Error('not listed');
    expect(await refusal(drafts.askImprovementDraft(coachA, { ...request, harderThan })))
      .toEqual(expect.objectContaining({ status: 409, code: 'IMPROVEMENT_DRAFT_REQUEST_KEY_REUSED' }));
    expect(await drafts.askImprovementDraft(coachA, request)).toEqual({ ...first, created: false });
  });

  test("the same key for a list the caller cannot read (its athlete deleted since): a conflict that does not name it", async () => {
    const request = usual({ athleteId: LATE });
    const first = await drafts.askImprovementDraft(coachA, request);
    if (first.kind !== 'listed') throw new Error('not listed');
    await sql('update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2', [GYM_A, LATE]);
    try {
      expect(await refusal(drafts.readImprovementDraft(coachA, first.draft.draftId))).toEqual(HIDDEN);
      expect(await refusal(ask(coachA, { requestKey: request.requestKey })))
        .toEqual({ status: 409, code: 'IMPROVEMENT_DRAFT_REQUEST_KEY_REUSED', message: 'This request was already used for another list of options.' });
    } finally {
      await sql('update pilot.athletes set deleted_at = null where organization_id = $1 and athlete_id = $2', [GYM_A, LATE]);
    }
  });

  test('two requests with one key at once: one row, and both get it', async () => {
    const request = usual();
    const both = await Promise.all([drafts.askImprovementDraft(coachA, request), drafts.askImprovementDraft(adminA, request)]);
    const ids = both.map((asked) => (asked.kind === 'listed' ? asked.draft.draftId : null));
    expect(ids[0]).toBe(ids[1]);
    expect(both.map((asked) => asked.kind === 'listed' && asked.created).sort()).toEqual([false, true]);
    expect((await sql('select count(*)::int as n from pilot.improvement_drafts where request_key = $1', [request.requestKey])).rows[0].n).toBe(1);
    expect(await auditOf(ids[0] as string)).toHaveLength(1);
  });

  test.each([
    ['the same request: the first row is returned', ADULT],
    ['another athlete: a conflict naming the first row', MINOR],
  ])('a request whose insert waits on another with its key, committed first, for %s, and nothing written', async (_label, heldFor) => {
    const request = usual();
    const held = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
    await held.connect();
    try {
      await held.query('begin');
      const first = await held.query(
        `insert into pilot.improvement_drafts (organization_id, row_id, draft_id, row_kind, athlete_id, created_by_account_id, request_key, limit_rows,
           target_kind, behaviour_key, algorithm_version, ordering, list)
         select $1, id, id, 'asked', $2, $3, $4, $5::jsonb, 'behaviour', $6, 'improve-held', 'unordered', '{"options":[],"pastALimit":[]}'::jsonb
           from gen_random_uuid() id returning row_id::text as id`,
        [GYM_A, heldFor, COACH_A, request.requestKey, JSON.stringify({ ...minorRows }), KEY],
      );
      const asking = drafts.askImprovementDraft(coachA, request).then((value) => ({ value }), (error: { status?: number; code?: string; message?: string }) => (
        { refused: { status: error.status, code: error.code, message: error.message } }));
      // Wait until the writer's insert is waiting on the held row's key.
      for (let tries = 0; ; tries += 1) {
        const waiting = await sql(`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and query like '%improvement_drafts%'`);
        if (waiting.rows[0].n > 0) break;
        if (tries > 200) throw new Error('the writer never waited');
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await held.query('commit');
      const id = first.rows[0].id;
      expect(await asking).toEqual(heldFor === ADULT
        ? { value: { kind: 'listed', created: false, draft: expect.objectContaining({ draftId: id, algorithmVersion: 'improve-held' }) } }
        : { refused: { status: 409, code: 'IMPROVEMENT_DRAFT_REQUEST_KEY_REUSED', message: `This request was already used for another list of options (${id}).` } });
      expect(await auditOf(id)).toEqual([]);
      expect((await sql('select count(*)::int as n from pilot.improvement_drafts where request_key = $1', [request.requestKey])).rows[0].n).toBe(1);
    } finally {
      await held.end();
    }
  });

  test("the asker's seat ends while its insert waits on another with its key: refused, not given the held row", async () => {
    const request = usual({ athleteId: LATE });
    const held = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
    await held.connect();
    try {
      await held.query('begin');
      const first = await held.query(
        `insert into pilot.improvement_drafts (organization_id, row_id, draft_id, row_kind, athlete_id, created_by_account_id, request_key, limit_rows,
           target_kind, behaviour_key, algorithm_version, ordering, list)
         select $1, id, id, 'asked', $2, $3, $4, $5::jsonb, 'behaviour', $6, 'improve-held', 'unordered', '{"options":[],"pastALimit":[]}'::jsonb
           from gen_random_uuid() id returning row_id::text as id`,
        [GYM_A, LATE, COACH_A, request.requestKey, JSON.stringify({ ...minorRows }), KEY],
      );
      const asking = drafts.askImprovementDraft(actor(LATE_COACH, GYM_A, 'coach'), request).then((value) => ({ value }),
        (error: { status?: number; code?: string; message?: string }) => ({ refused: { status: error.status, code: error.code, message: error.message } }));
      for (let tries = 0; ; tries += 1) {
        const waiting = await sql(`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and query like '%improvement_drafts%'`);
        if (waiting.rows[0].n > 0) break;
        if (tries > 200) throw new Error('the writer never waited');
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await sql('update pilot.organization_memberships set active_flag = false where account_id = $1', [LATE_COACH]);
      await held.query('commit');
      expect(await asking).toEqual({ refused: NOT_PERMITTED });
      expect(await auditOf(first.rows[0].id)).toEqual([]);
      expect((await sql('select count(*)::int as n from pilot.improvement_drafts where request_key = $1', [request.requestKey])).rows[0].n).toBe(1);
    } finally {
      await held.end();
      await sql('update pilot.organization_memberships set active_flag = true where account_id = $1', [LATE_COACH]);
    }
  });

  test('a limit that changes between two requests with one key: the one whose gather then stops is given the saved draft', async () => {
    await athlete(GYM_A, CHANGES, '2012-04-03');
    await limit(CHANGES, 'heat_exposure_minutes_per_session', 20, null, 'minutes');
    await limit(CHANGES, 'weight_cut_max_percent_body_weight', 2, null, 'percent_body_weight');
    await limit(CHANGES, 'supervision', null, 'Made-up supervision words', 'text');
    await sql(
      `insert into pilot.athlete_contact_caps (organization_id, cap_id, athlete_id, highest_allowed_stage, max_hard_open_sessions_per_7_days, note, set_by_account_id, set_by_role)
       values ($1, gen_random_uuid(), $2, 'light_technical', 2, '', $3, 'coach')`,
      [GYM_A, CHANGES, COACH_A],
    );
    const request = usual({ athleteId: CHANGES });
    const real = loader.loadImprovementGatherWithLimits;
    let saved: Awaited<ReturnType<typeof drafts.askImprovementDraft>> | undefined;
    let inside = false;
    // The second request's gather: the first request runs and saves its draft (its own gather is the real one), then a
    // limit is cleared (a newer row with no value), and the second's own gather reads that and stops.
    jest.spyOn(loader, 'loadImprovementGatherWithLimits').mockImplementation(async (...args) => {
      if (inside) return real(...args);
      inside = true;
      saved = await drafts.askImprovementDraft(coachA, request);
      await limit(CHANGES, 'supervision', null, null, 'text');
      return real(...args);
    });
    const second = await drafts.askImprovementDraft(coachA, request);
    if (saved?.kind !== 'listed') throw new Error('the first request did not save a draft');
    expect(second).toEqual({ ...saved, created: false });
    expect(await auditOf(saved.draft.draftId)).toHaveLength(1);
    jest.restoreAllMocks();
    // Positive control: the cleared limit does stop the gather; a new key gets the stop.
    expect(await ask(coachA, { athleteId: CHANGES })).toEqual({ kind: 'stopped', stop: expect.objectContaining({ reason: 'limits_not_set' }) });
  });
});

describe('the read', () => {
  test('staff who reach the athlete read the draft as stored, with each option named from its version now', async () => {
    const asked = await listedDraft(coachA, { gapId: GAP });
    const read = await drafts.readImprovementDraft(adminA, asked.draft.draftId);
    expect(read).toEqual(asked.draft);
    expect(Object.keys(read).sort()).toEqual(['algorithmVersion', 'askedOn', 'athleteId', 'createdAt', 'draftId', 'gapId', 'harderThan', 'limitRows',
      'list', 'names', 'ordering', 'target', 'targetChosenOn']);
    const list = read.list as Stored;
    expect(read.names[option(list, 'drill', 'jab', 'A')?.key]).toBe('Jab on the line');
    expect(read.names[option(list, 'workout', 't-pads', null)?.key]).toBe('Pad rounds');
    // The name is the version's as it is now: a purge's scrub of a typed name shows here.
    await sql(`update pilot.drill_library set name = '[name] jab' where organization_id = $1 and drill_id = 'jab'`, [GYM_A]);
    try {
      expect((await drafts.readImprovementDraft(coachA, asked.draft.draftId)).names[option(list, 'drill', 'jab', 'A')?.key]).toBe('[name] jab');
    } finally {
      await sql(`update pilot.drill_library set name = 'Jab on the line' where organization_id = $1 and drill_id = 'jab'`, [GYM_A]);
    }
  });

  test('two versions of one lineage are each named by their own, and a version only another gym holds by none', async () => {
    for (const [org, drillId, version, name] of [[GYM_A, 'jab-v2', 2, 'Jab, the second version'], [GYM_B, 'jab-v9', 9, 'Another gym\'s jab']] as const) {
      await sql(
        `insert into pilot.drill_library
           (organization_id, drill_id, lineage_id, version, superseded_at, name, discipline, category, difficulty, skill_id, contact_level,
            target_behavior, purpose, standard_setup, execution, what_good_looks_like, what_bad_looks_like, active)
         values ($1, $2, 'jab', $3, now(), $4, 'boxing', 'offense', 'beginner', $5, 'none', 'T.', 'P.', 'S.', 'E.', 'G.', 'B.', true)`,
        [org, drillId, version, name, CODE],
      );
    }
    await sql(
      `insert into pilot.workout_templates (organization_id, template_id, lineage_id, version, name, session_type, duration_minutes, intent)
       values ($1, 't-pads-v7', 't-pads', 7, 'Pads of another gym', 'technical', 30, 'intent')`, [GYM_B],
    );
    const at = (version: number, key: string, kind = 'drill') => ({
      key, identity: kind === 'drill' ? { kind, lineage: 'jab', version, demandLevel: 'A' } : { kind, lineage: 't-pads', version, demandLevel: null },
    });
    const { rows } = await sql(
      `insert into pilot.improvement_drafts (organization_id, row_id, draft_id, row_kind, athlete_id, created_by_account_id, limit_rows,
         target_kind, behaviour_key, algorithm_version, ordering, list)
       select $1, id, id, 'asked', $2, $3, $4::jsonb, 'behaviour', $5, 'improve-versions', 'unordered', $6::jsonb from gen_random_uuid() id
       returning row_id::text as id`,
      [GYM_A, ADULT, COACH_A, JSON.stringify(minorRows), KEY, JSON.stringify({ options: [at(2, 'k2'), at(1, 'k1'), at(1, 'w1', 'workout')], pastALimit: [at(9, 'k9'), at(7, 'w7', 'workout')] })],
    );
    expect((await drafts.readImprovementDraft(coachA, rows[0].id)).names)
      .toEqual({ k1: 'Jab on the line', k2: 'Jab, the second version', k9: null, w1: 'Pad rounds', w7: null });
  });

  test('not there, not this gym\'s, not staff, a lapsed seat, malformed, and an athlete deleted since: one answer', async () => {
    const asked = await listedDraft(coachA, { athleteId: MINOR });
    const id = asked.draft.draftId;
    // The three seats below are still in force here, so it is the gate's own query that refuses them.
    expect((await sql('select account_id from pilot.organization_memberships where organization_id = $1 and active_flag and account_id = any($2) order by 1',
      [GYM_A, [OFF_A, DELETED_A, SEATED_A]])).rows.map((row) => row.account_id)).toEqual([DELETED_A, OFF_A, SEATED_A].sort());
    for (const [who, draftId] of [
      [coachA, randomUUID()], [actor(COACH_B, GYM_B, 'coach'), id], [actor(PARENT_A, GYM_A, 'parent'), id],
      [actor(LOGIN_A, GYM_A, 'athlete', MINOR), id], [actor(OWNER, GYM_A, 'platform_owner'), id], [actor(LAPSED_A, GYM_A, 'coach'), id],
      [actor(COACH_B, GYM_A, 'coach'), id], [actor(OFF_A, GYM_A, 'coach'), id], [actor(DELETED_A, GYM_A, 'coach'), id],
      [actor(SEATED_A, GYM_A, 'coach', MINOR), id],
      [coachA, 'not-a-draft'], [coachA, `${id}x`],
    ] as const) {
      expect([who.accountId, draftId, await refusal(drafts.readImprovementDraft(who, draftId))]).toEqual([who.accountId, draftId, HIDDEN]);
    }
    await sql('update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2', [GYM_A, MINOR]);
    try {
      expect(await refusal(drafts.readImprovementDraft(coachA, id))).toEqual(HIDDEN);
    } finally {
      await sql('update pilot.athletes set deleted_at = null where organization_id = $1 and athlete_id = $2', [GYM_A, MINOR]);
    }
    expect((await drafts.readImprovementDraft(coachA, id)).draftId).toBe(id);
  });
});
