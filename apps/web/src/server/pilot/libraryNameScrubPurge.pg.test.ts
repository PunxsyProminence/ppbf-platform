// Real PostgreSQL proof that the retention purge (scripts/pilot-cleanup-deleted-data.mjs, run as its own process)
// takes a deleted person's name out of the drill and workout names, and the steps named in words, that a person
// TYPED IN THE APP, and leaves every imported one as it is (ALGO-IMPROVE slice 12, Overwatch 8257046563): its words
// are often surnames, and nothing checks an import for a member's name. The in-app versions here are made by the app's own edit
// paths (drillLibraryEdit.ts, workoutTemplateEdit.ts), so the audit row the purge reads is the one they write.
// A current name that would come out the same as another takes its own row's id (Overwatch: answer A). The doubts the
// PR names are pinned here, and a draft read after the purge shows the scrubbed names (improvementDrafts.ts).
//
// Spins up the disposable local-only embedded Postgres the other suites use. It NEVER connects to production or
// staging.

import { type ChildProcessByStdio, execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

let activeConnectionString: string | null = null;

// Each call opens its own connection, as db.ts's pool does.
const once = async (text: string, values: unknown[] = []) => {
  if (!activeConnectionString) throw new Error('test bug: no active embedded database');
  const own = new Client({ connectionString: activeConnectionString });
  await own.connect();
  try {
    return (await own.query(text, values)).rows;
  } finally {
    await own.end();
  }
};
jest.mock('./db', () => ({
  query: jest.fn(async (text: string, values?: unknown[]) => once(text, values)),
  queryOne: jest.fn(async (text: string, values?: unknown[]) => (await once(text, values))[0] ?? null),
  withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => {
    if (!activeConnectionString) throw new Error('test bug: no active embedded database');
    const own = new Client({ connectionString: activeConnectionString });
    await own.connect();
    try {
      await own.query('BEGIN');
      try {
        const result = await fn({ query: (text: string, values: unknown[]) => own.query(text, values) });
        await own.query('COMMIT');
        return result;
      } catch (error) {
        await own.query('ROLLBACK').catch(() => {});
        throw error;
      }
    } finally {
      await own.end();
    }
  }),
}));

import { MINT } from './contentImport/ids';
import { editLibraryDrill, parseDrillLibraryEdit } from './drillLibraryEdit';
import { withdrawLibraryDrill } from './drillLibraryWithdraw';
import { readImprovementDraft } from './improvementDrafts';
import { editWorkoutTemplate, parseWorkoutTemplateEdit } from './workoutTemplateEdit';

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-library-name-scrub-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const CLEANUP_SCRIPT = path.resolve(__dirname, '../../../scripts/pilot-cleanup-deleted-data.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const DATABASE_NAME = 'ppbf_test_library_name_scrub';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG = 'org-ln-1';
const OTHER_ORG = 'org-ln-2';
const COACH = 'acct-ln-coach';
const ADMIN = 'acct-ln-admin';
const PURGED = 'ath-ln-purged'; // Ellis Cross, deleted three years ago
const LIVE = 'ath-ln-live'; // Sam Lake

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;

const connectionStringFor = (database: string) => `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}`;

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

function runCleanup(apply: boolean) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    execFile(process.execPath, [CLEANUP_SCRIPT], {
      env: {
        ...process.env,
        AZURE_POSTGRES_CONNECTION_STRING: connectionStringFor(DATABASE_NAME),
        PPBF_EXPECTED_POSTGRES_HOSTNAME: 'localhost',
        PPBF_EXPECTED_POSTGRES_DATABASE: DATABASE_NAME,
        PPBF_POSTGRES_DISABLE_SSL: 'true',
        PPBF_RETENTION_STORAGE_ACCOUNT_URL: '',
        PPBF_RETENTION_APPLY: apply ? 'true' : 'false',
      },
    }, (_error, stdout, stderr) => {
      const line = `${stdout}${stderr}`.split('\n').find((entry) => entry.trim().startsWith('{'));
      if (!line) {
        reject(new Error(`No JSON output. stdout=${stdout} stderr=${stderr}`));
        return;
      }
      resolve(JSON.parse(line) as Record<string, unknown>);
    });
  });
}

async function newGym(organizationId: string) {
  await db.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [organizationId]);
  await db.query(
    `insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model)
     values ($1, 'boxing', 'Boxing', 'striking', 'head_impact'), ($1, 'conditioning', 'Conditioning', 'non_contact', 'none')`,
    [organizationId],
  );
  await db.query(`insert into pilot.accounts (account_id, role, organization_id) values ($1, 'coach', $2), ($3, 'organization_admin', $2)`,
    [`${COACH}@${organizationId}`, organizationId, `${ADMIN}@${organizationId}`]);
  await db.query(
    `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'organization_admin', true)`,
    [`${ADMIN}@${organizationId}`, organizationId],
  );
}

/** One drill as an import leaves it: v1, two levels, a stop rule, a cue and a transfer claim. */
async function importDrill(organizationId: string, drillId: string, name: string, discipline = 'boxing') {
  await db.query(
    `insert into pilot.drill_library
       (organization_id, drill_id, lineage_id, version, name, discipline, category, difficulty,
        target_behavior, purpose, standard_setup, execution, what_good_looks_like, what_bad_looks_like,
        common_errors, corrections, equipment_needed, grounding_claim_ids, field_provenance, created_by_account_id, created_by_role)
     values ($1,$2,$2,1,$3,$4,'footwork','intermediate','Target.','Old purpose.','Setup.','Old execution.',
             'Good.','Bad.','Errors.','Corrections.','Gloves',array['A1-001'],'PPBF source manual v3','acct-import','organization_admin')`,
    [organizationId, drillId, name, discipline],
  );
  for (const [level, start] of [['A', false], ['B', true]] as const) {
    await db.query(
      `insert into pilot.drill_scale_levels
         (organization_id, scale_id, drill_id, scale_level, is_starting_point, demand_description, authoring_state)
       values ($1,$2,$3,$4,$5,$6,'literature_grounded_draft')`,
      [organizationId, MINT.scale(drillId, level), drillId, level, start, `Level ${level} demand.`],
    );
  }
  await db.query(
    `insert into pilot.drill_stop_rules (organization_id, stop_rule_id, drill_id, ordinal, condition_text, rule_kind)
     values ($1,$2,$3,1,'Stop when tired.','fatigue')`,
    [organizationId, MINT.stopRule(drillId, '1'), drillId],
  );
  await db.query(
    `insert into pilot.drill_cues (organization_id, cue_id, drill_id, cue_text, cue_family, focus_type)
     values ($1,$2,$3,'Eyes up','stance','external')`,
    [organizationId, MINT.cue(drillId, 'Eyes up'), drillId],
  );
  await db.query(
    `insert into pilot.transfer_claims (organization_id, transfer_id, drill_id, claim_kind, statement)
     values ($1,$2,$3,'cognitive_demand','Reads a moving target.')`,
    [organizationId, MINT.transfer(drillId, 'cognitive_demand', 'Reads a moving target.'), drillId],
  );
}

/** One template as an import leaves it: v1, a step named in words, a drill step, and a details-only step. */
async function importTemplate(organizationId: string, templateId: string, name: string, words: string, drillId: string) {
  await db.query(
    `insert into pilot.workout_templates
       (organization_id, template_id, lineage_id, version, name, session_type, difficulty, age_band, duration_minutes, intent, coach_notes)
     values ($1,$2,$2,1,$3,'technical','intermediate','any',45,'Old intent.','Old notes.')`,
    [organizationId, templateId, name],
  );
  for (const [ordinal, block, drill, text, details] of [
    [1, 'warmup', null, words, '{}'], [2, 'technical', drillId, null, '{}'], [3, 'cooldown', null, null, '{"parts":["Breathe"]}'],
  ] as const) {
    await db.query(
      `insert into pilot.workout_template_items
         (organization_id, item_id, template_id, ordinal, block, drill_id, free_text_drill, scale_level, duration_minutes, contact_level, details)
       values ($1,$2,$3,$4,$5,$6,$7,'B',5,'none',$8::jsonb)`,
      [organizationId, MINT.templateItem(templateId, String(ordinal)), templateId, ordinal, block, drill, text, details],
    );
  }
}

const editDrill = async (organizationId: string, body: Record<string, unknown>) => (await editLibraryDrill({
  organizationId, request: parseDrillLibraryEdit(body), actorAccountId: `${COACH}@${organizationId}`, actorRole: 'coach',
})).drill_id;

async function editTemplate(
  organizationId: string, templateId: string, over: { name?: string; intent?: string; words?: string; reverse?: boolean },
) {
  const items = (await db.query<{ item_id: string }>(
    'select item_id from pilot.workout_template_items where organization_id = $1 and template_id = $2 order by ordinal',
    [organizationId, templateId],
  )).rows;
  const result = await editWorkoutTemplate({
    organizationId,
    request: parseWorkoutTemplateEdit({
      template_id: templateId,
      ...(over.name ? { name: over.name } : {}),
      ...(over.intent ? { intent: over.intent } : {}),
      ...(over.words ? { items: items.map((item, index) => (index === 0 ? { item_id: item.item_id, free_text_drill: over.words } : { item_id: item.item_id })) } : {}),
      // The list's order is the new ordinals (workoutTemplateEdit.ts).
      ...(over.reverse ? { items: [...items].reverse().map((item) => ({ item_id: item.item_id })) } : {}),
    }),
    actorAccountId: `${COACH}@${organizationId}`,
    actorRole: 'coach',
  });
  return result.template_id;
}

const drillNames = async (organizationId: string, lineage: string) => (await db.query<{ name: string }>(
  'select name from pilot.drill_library where organization_id = $1 and lineage_id = $2 order by version', [organizationId, lineage],
)).rows.map((row) => row.name);
const templateNames = async (organizationId: string, lineage: string) => (await db.query<{ name: string }>(
  'select name from pilot.workout_templates where organization_id = $1 and lineage_id = $2 order by version', [organizationId, lineage],
)).rows.map((row) => row.name);
const typedSteps = async (organizationId: string, lineage: string) => (await db.query<{ words: string }>(
  `select i.free_text_drill as words from pilot.workout_template_items i
     join pilot.workout_templates t on t.organization_id = i.organization_id and t.template_id = i.template_id
    where i.organization_id = $1 and t.lineage_id = $2 and i.free_text_drill is not null order by t.version`,
  [organizationId, lineage],
)).rows.map((row) => row.words);

/** Every name and typed step in a gym, for comparing before and after. */
async function everything(organizationId: string) {
  return (await db.query(
    `select 'drill' as kind, drill_id as id, name as text from pilot.drill_library where organization_id = $1
     union all select 'template', template_id, name from pilot.workout_templates where organization_id = $1
     union all select 'step', item_id, free_text_drill from pilot.workout_template_items where organization_id = $1 and free_text_drill is not null
     order by 1, 2`,
    [organizationId],
  )).rows;
}

let typedDrill: string[];
let typedTemplate: string[];
let clash: { taken: string; theirs: string; upper: string; lower: string };
let bags: { one: string; two: string };
let draftId: string;
const reader = { accountId: `${ADMIN}@${ORG}`, organizationId: ORG, role: 'organization_admin' as const, athleteId: null };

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
  await admin.query(`drop database if exists ${DATABASE_NAME}`);
  await admin.query(`create database ${DATABASE_NAME}`);
  await admin.end();
  db = new Client({ connectionString: connectionStringFor(DATABASE_NAME) });
  await db.connect();
  await applyFullSchema(db, { infraDir: INFRA_DIR });
  activeConnectionString = connectionStringFor(DATABASE_NAME);

  await newGym(ORG);
  await newGym(OTHER_ORG);
  await db.query(
    `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id,
        created_at, updated_at, deleted_at)
     values ($1, $2, 'Ellis Cross', '2012-04-03', 'youth-60', 'active', 'Guardian', false, $4, now(), now(), now() - interval '3 years'),
            ($1, $3, 'Sam Lake', '2011-02-09', 'youth-65', 'active', 'Guardian', true, $4, now(), now(), null)`,
    [ORG, PURGED, LIVE, `${COACH}@${ORG}`],
  );

  // 1. Imported names and steps holding "Cross", and 3. a coach's edit of something else beside them.
  await importDrill(ORG, 'drl_ln_transfer', 'Cross From the Transfer');
  await editDrill(ORG, { drill_id: 'drl_ln_transfer', cues: ['Eyes up', 'Chin down'] });
  await importTemplate(ORG, 'wtp_ln_round', 'Cross Finish Round', 'Cross pad rounds', 'drl_ln_transfer');
  await editTemplate(ORG, 'wtp_ln_round', { intent: 'Coach intent.' });
  // A withdrawal writes its own audit row on the imported version (drillLibraryWithdraw.ts): not an edit.
  await importDrill(ORG, 'drl_ln_guard', 'Cross guard');
  await withdrawLibraryDrill({ organizationId: ORG, actorAccountId: `${ADMIN}@${ORG}`, actorRole: 'organization_admin', drillId: 'drl_ln_guard' });

  // 2. A name and a step a coach typed with "Cross" in them, carried into the version after.
  await importDrill(ORG, 'drl_ln_slip', 'Slip line');
  const renamed = await editDrill(ORG, { drill_id: 'drl_ln_slip', name: 'Cross slip line' });
  await editDrill(ORG, { drill_id: renamed, purpose: 'Coach purpose.' });
  typedDrill = await drillNames(ORG, 'drl_ln_slip');
  await importTemplate(ORG, 'wtp_ln_pads', 'Pad day', 'Skip rope', 'drl_ln_slip');
  const retyped = await editTemplate(ORG, 'wtp_ln_pads', { name: 'Cross pad day', words: 'Shadow rounds with Cross' });
  await editTemplate(ORG, retyped, { intent: 'Coach intent.' });
  typedTemplate = await templateNames(ORG, 'wtp_ln_pads');
  // Typed in the app, though another lineage imported the same words: the comparison is with this lineage's own.
  await importTemplate(ORG, 'wtp_ln_copy', 'Copy day', 'Skip rope', 'drl_ln_slip');
  await editTemplate(ORG, 'wtp_ln_copy', { words: 'Cross pad rounds' });

  // A live athlete's name a coach typed, and another gym's typed name: both stay.
  await importDrill(ORG, 'drl_ln_lake', 'Lake ladder');
  await editDrill(ORG, { drill_id: 'drl_ln_lake', name: 'Sam Lake ladder' });
  await importDrill(OTHER_ORG, 'drl_ln_other', 'Slip line');
  await editDrill(OTHER_ORG, { drill_id: 'drl_ln_other', name: 'Cross slip line' });
  await importTemplate(OTHER_ORG, 'wtp_ln_other', 'Pad day', 'Skip rope', 'drl_ln_other');
  await editTemplate(OTHER_ORG, 'wtp_ln_other', { name: 'Cross pad day', words: 'Shadow rounds with Cross' });

  // Answer A: a typed name that would come out as another current name, and two that would come out the same.
  await importDrill(ORG, 'drl_ln_taken', 'Hook ladder');
  const taken = await editDrill(ORG, { drill_id: 'drl_ln_taken', name: '[name] hook ladder' });
  await importDrill(ORG, 'drl_ln_theirs', 'Hook rungs');
  const theirs = await editDrill(ORG, { drill_id: 'drl_ln_theirs', name: 'Cross hook ladder' });
  await importDrill(ORG, 'drl_ln_upper', 'Jab rungs');
  const upper = await editDrill(ORG, { drill_id: 'drl_ln_upper', name: 'Cross jab ladder' });
  await importDrill(ORG, 'drl_ln_lower', 'Jab steps');
  const lower = await editDrill(ORG, { drill_id: 'drl_ln_lower', name: 'cross jab ladder' });
  clash = { taken, theirs, upper, lower };
  // Answer A for workouts: two typed names that come out the same.
  await importTemplate(ORG, 'wtp_ln_bag1', 'Bag day', 'Skip rope', 'drl_ln_slip');
  const one = await editTemplate(ORG, 'wtp_ln_bag1', { name: 'Cross bag day' });
  await importTemplate(ORG, 'wtp_ln_bag2', 'Bag work', 'Skip rope', 'drl_ln_slip');
  const two = await editTemplate(ORG, 'wtp_ln_bag2', { name: 'Ellis bag day' });
  bags = { one, two };

  // The doubts the PR names: a typed name the same as an imported one of its lineage is left; a coach's change to an
  // imported name, in its letters' case or by a word added, makes it typed.
  await importDrill(ORG, 'drl_ln_back', 'Cross back');
  const back = await editDrill(ORG, { drill_id: 'drl_ln_back', name: 'Cross back two' });
  await editDrill(ORG, { drill_id: back, name: 'Cross back' });
  await importDrill(ORG, 'drl_ln_case', 'Cross over');
  await editDrill(ORG, { drill_id: 'drl_ln_case', name: 'cross over' });
  await importDrill(ORG, 'drl_ln_more', 'Cross cut');
  await editDrill(ORG, { drill_id: 'drl_ln_more', name: 'Cross cut wide' });
  // An imported step a coach moved to another position is still the import's: the comparison is at any position.
  await importTemplate(ORG, 'wtp_ln_move', 'Move day', 'Cross slip rounds', 'drl_ln_slip');
  await editTemplate(ORG, 'wtp_ln_move', { reverse: true });
  // A drill's clash is within its discipline: two typed names that come out the same in two disciplines keep no id.
  await importDrill(ORG, 'drl_ln_box', 'Step box');
  await editDrill(ORG, { drill_id: 'drl_ln_box', name: 'Cross step drill' });
  await importDrill(ORG, 'drl_ln_cond', 'Step cond', 'conditioning');
  await editDrill(ORG, { drill_id: 'drl_ln_cond', name: 'Ellis step drill' });
  // The name twice in one value.
  await importDrill(ORG, 'drl_ln_twice', 'Twice drill');
  await editDrill(ORG, { drill_id: 'drl_ln_twice', name: 'Cross to Cross' });
  // Typed, though another lineage imported the same name: the comparison is with this lineage's own, for drills and
  // workouts as for steps. The other lineage's imported name ("Cross cut" above) is no longer current, so it is no clash.
  await importDrill(ORG, 'drl_ln_lin', 'Lin cut');
  await editDrill(ORG, { drill_id: 'drl_ln_lin', name: 'Cross cut' });
  await importTemplate(ORG, 'wtp_ln_old', 'Cross old day', 'Skip rope', 'drl_ln_slip');
  await editTemplate(ORG, 'wtp_ln_old', { name: 'Old day' });
  await importTemplate(ORG, 'wtp_ln_lin', 'Lin day', 'Skip rope', 'drl_ln_slip');
  await editTemplate(ORG, 'wtp_ln_lin', { name: 'Cross old day' });
  // A typed step that changed only its letters' case is typed, and a lower-case name in it is found (8275269103).
  await importTemplate(ORG, 'wtp_ln_stepcase', 'Case day', 'Cross jab rounds', 'drl_ln_slip');
  await editTemplate(ORG, 'wtp_ln_stepcase', { words: 'cross jab rounds' });
  // The other gym's rows under this gym's ids (8275269103): a template with the id of one whose step was imported here,
  // whose own lineage holds no such step; and in-app edit rows naming this gym's imported versions. Neither makes an
  // import here typed.
  await importTemplate(OTHER_ORG, 'wtp_ln_round', 'Far round', 'Skip rope', 'drl_ln_other');
  for (const [entity, id] of [['drill_library', 'drl_ln_transfer'], ['workout_template', 'wtp_ln_round']]) {
    await db.query(
      `insert into pilot.audit_events (event_type, actor_account_id, actor_role, organization_id, entity_type, entity_id, details)
       values ('update', $1, 'coach', $2, $3, $4, '{"action":"in_app_edit"}'::jsonb)`,
      [`${COACH}@${OTHER_ORG}`, OTHER_ORG, entity, id],
    );
  }

  // A live athlete's list naming a typed drill version, an imported one and a typed workout version, as the writer
  // stores it.
  await db.query(
    `insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id)
     values ($1, 'bk_ln_slip', 'Slips the jab', 'SK-JAB-01', $2)`, [ORG, `${ADMIN}@${ORG}`],
  );
  const option = (key: string, kind: string, lineage: string, version: number, demandLevel: string | null) => (
    { key, identity: { kind, lineage, version, demandLevel } });
  const notSet = Object.fromEntries(['heat_exposure_minutes_per_session', 'weight_cut_max_percent_body_weight', 'supervision',
    'highest_allowed_stage', 'max_hard_open_sessions_per_7_days'].map((limit) => [limit, 'not_set']));
  draftId = (await db.query(
    `insert into pilot.improvement_drafts (organization_id, row_id, draft_id, row_kind, athlete_id, created_by_account_id, limit_rows,
       target_kind, behaviour_key, algorithm_version, ordering, list)
     select $1, id, id, 'asked', $2, $3, $4::jsonb, 'behaviour', 'bk_ln_slip', 'improve-purge', 'unordered', $5::jsonb from gen_random_uuid() id
     returning row_id::text as id`,
    [ORG, LIVE, `${ADMIN}@${ORG}`, JSON.stringify(notSet), JSON.stringify({
      options: [option('typed', 'drill', 'drl_ln_slip', 2, 'A'), option('imported', 'drill', 'drl_ln_transfer', 1, 'A')],
      pastALimit: [option('workout', 'workout', 'wtp_ln_pads', 2, null)],
    })],
  )).rows[0].id;
});

afterAll(async () => {
  activeConnectionString = null;
  await db?.end().catch(() => {});
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 15_000);
    timer.unref();
    serverProcess.once('exit', () => { clearTimeout(timer); resolve(); });
    serverProcess.kill('SIGTERM');
  });
  await fs.rm(DATA_DIR, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(() => {});
});

describe('a deleted person\'s name in the drill and workout names', () => {
  test('the fixtures are what they say: each edit wrote a version and the audit row the purge reads', async () => {
    expect(typedDrill).toEqual(['Slip line', 'Cross slip line', 'Cross slip line']);
    expect(typedTemplate).toEqual(['Pad day', 'Cross pad day', 'Cross pad day']);
    expect(await typedSteps(ORG, 'wtp_ln_pads')).toEqual(['Skip rope', 'Shadow rounds with Cross', 'Shadow rounds with Cross']);
    expect(await drillNames(ORG, 'drl_ln_transfer')).toEqual(['Cross From the Transfer', 'Cross From the Transfer']);
    const { rows } = await db.query(
      `select entity_type, count(*)::int as n from pilot.audit_events
        where organization_id = $1 and details->>'action' = 'in_app_edit' group by 1 order by 1`,
      [ORG],
    );
    expect(rows).toEqual([{ entity_type: 'drill_library', n: 16 }, { entity_type: 'workout_template', n: 10 }]);
    expect((await db.query(
      `select count(*)::int as n from pilot.audit_events where organization_id = $1 and entity_id = 'drl_ln_guard' and details->>'action' = 'withdraw'`,
      [ORG],
    )).rows).toEqual([{ n: 1 }]);
    expect(await drillNames(ORG, 'drl_ln_back')).toEqual(['Cross back', 'Cross back two', 'Cross back']);
    expect((await db.query(
      `select t.version, i.ordinal from pilot.workout_template_items i
         join pilot.workout_templates t on t.organization_id = i.organization_id and t.template_id = i.template_id
        where i.organization_id = $1 and t.lineage_id = 'wtp_ln_move' and i.free_text_drill = 'Cross slip rounds' order by 1`,
      [ORG],
    )).rows).toEqual([{ version: 1, ordinal: 1 }, { version: 2, ordinal: 3 }]);
    expect(await typedSteps(OTHER_ORG, 'wtp_ln_other')).toEqual(['Skip rope', 'Shadow rounds with Cross']);
    expect(await templateNames(OTHER_ORG, 'wtp_ln_other')).toEqual(['Pad day', 'Cross pad day']);
    expect(await drillNames(ORG, 'drl_ln_cond')).toEqual(['Step cond', 'Ellis step drill']);
    expect(await typedSteps(ORG, 'wtp_ln_stepcase')).toEqual(['Cross jab rounds', 'cross jab rounds']);
    expect(await typedSteps(OTHER_ORG, 'wtp_ln_round')).toEqual(['Skip rope']);
    expect((await db.query(
      `select count(*)::int as n from pilot.audit_events where organization_id = $1 and entity_id = any($2::text[]) and details->>'action' = 'in_app_edit'`,
      [OTHER_ORG, ['drl_ln_transfer', 'wtp_ln_round']],
    )).rows).toEqual([{ n: 2 }]);
    // Positive control for the read after the purge: before it, the list's names are as typed.
    expect((await readImprovementDraft(reader, draftId)).names)
      .toEqual({ typed: 'Cross slip line', imported: 'Cross From the Transfer', workout: 'Cross pad day' });
  });

  test('a dry run counts what it would scrub and changes nothing', async () => {
    const before = await everything(ORG);
    const dry = await runCleanup(false);
    expect(dry).toMatchObject({
      event: 'retention.cleanup.dry-run',
      would_scrub_drill_library_names: 12, would_scrub_workout_template_names: 5, would_scrub_workout_template_step_names: 4,
    });
    expect(await everything(ORG)).toEqual(before);
  });

  test('with no audit table nothing can say what was typed, so every match is counted (a dry run)', async () => {
    // Every name holding the person's name in this gym: 19 drill versions, 8 workout versions and 9 steps (counted by
    // hand from the fixtures), the imported ones included.
    const before = await everything(ORG);
    await db.query('alter table pilot.audit_events rename to audit_events_away');
    try {
      expect(await runCleanup(false)).toMatchObject({
        event: 'retention.cleanup.dry-run',
        would_scrub_drill_library_names: 19, would_scrub_workout_template_names: 8, would_scrub_workout_template_step_names: 9,
      });
    } finally {
      await db.query('alter table pilot.audit_events_away rename to audit_events');
    }
    expect(await everything(ORG)).toEqual(before);
  });

  test('the purge scrubs only what a person typed, in that version and the ones after it', async () => {
    const other = await everything(OTHER_ORG);
    const done = await runCleanup(true);
    expect(done).toMatchObject({
      event: 'retention.cleanup.completed',
      drill_library_names_scrubbed: 12, workout_template_names_scrubbed: 5, workout_template_step_names_scrubbed: 4,
    });
    expect((await db.query('select 1 from pilot.athletes where athlete_id = $1', [PURGED])).rows).toEqual([]);

    // 1 and 3: imported names and steps stay, also in a version where a coach edited something else, and also where
    // another gym's rows carry the same ids.
    expect(await drillNames(ORG, 'drl_ln_transfer')).toEqual(['Cross From the Transfer', 'Cross From the Transfer']);
    expect(await drillNames(ORG, 'drl_ln_guard')).toEqual(['Cross guard']);
    expect(await templateNames(ORG, 'wtp_ln_round')).toEqual(['Cross Finish Round', 'Cross Finish Round']);
    expect(await typedSteps(ORG, 'wtp_ln_round')).toEqual(['Cross pad rounds', 'Cross pad rounds']);
    // 2: typed ones are scrubbed, in their version and the one after; the imported v1 stays.
    expect(await drillNames(ORG, 'drl_ln_slip')).toEqual(['Slip line', '[name] slip line', '[name] slip line']);
    expect(await templateNames(ORG, 'wtp_ln_pads')).toEqual(['Pad day', '[name] pad day', '[name] pad day']);
    expect(await typedSteps(ORG, 'wtp_ln_pads')).toEqual(['Skip rope', 'Shadow rounds with [name]', 'Shadow rounds with [name]']);
    expect(await typedSteps(ORG, 'wtp_ln_copy')).toEqual(['Skip rope', '[name] pad rounds']);
    // A live athlete's name stays, and so does another gym's.
    expect(await drillNames(ORG, 'drl_ln_lake')).toEqual(['Lake ladder', 'Sam Lake ladder']);
    expect(await everything(OTHER_ORG)).toEqual(other);
    // The doubts: a typed name the same as its lineage's imported one is left; a change of case or a word added is typed.
    expect(await drillNames(ORG, 'drl_ln_back')).toEqual(['Cross back', '[name] back two', 'Cross back']);
    expect(await drillNames(ORG, 'drl_ln_case')).toEqual(['Cross over', '[name] over']);
    expect(await drillNames(ORG, 'drl_ln_more')).toEqual(['Cross cut', '[name] cut wide']);
    // An imported step moved to another position by a coach is left.
    expect(await typedSteps(ORG, 'wtp_ln_move')).toEqual(['Cross slip rounds', 'Cross slip rounds']);
    // A step retyped in lower case is typed, and its lower-case name goes; the import it came from stays.
    expect(await typedSteps(ORG, 'wtp_ln_stepcase')).toEqual(['Cross jab rounds', '[name] jab rounds']);
    // The name twice in one value goes twice; a typed value the same as another lineage's imported one is scrubbed.
    expect(await drillNames(ORG, 'drl_ln_twice')).toEqual(['Twice drill', '[name] to [name]']);
    expect(await drillNames(ORG, 'drl_ln_lin')).toEqual(['Lin cut', '[name] cut']);
    expect(await drillNames(ORG, 'drl_ln_more')).toEqual(['Cross cut', '[name] cut wide']);
    expect(await templateNames(ORG, 'wtp_ln_old')).toEqual(['Cross old day', 'Old day']);
    expect(await templateNames(ORG, 'wtp_ln_lin')).toEqual(['Lin day', '[name] old day']);
  });

  test('a draft read after the purge shows the scrubbed names of the typed versions it lists, and the imported one as it was', async () => {
    expect((await readImprovementDraft(reader, draftId)).names)
      .toEqual({ typed: '[name] slip line', imported: 'Cross From the Transfer', workout: '[name] pad day' });
  });

  test('a scrubbed current name that would equal another takes its own row\'s id; one that is not current needs none', async () => {
    const name = async (id: string) => (await db.query<{ name: string }>(
      'select name from pilot.drill_library where organization_id = $1 and drill_id = $2', [ORG, id],
    )).rows[0]?.name;
    expect(await name(clash.taken)).toBe('[name] hook ladder');
    expect(await name(clash.theirs)).toBe(`[name] hook ladder (${clash.theirs})`);
    expect(await name(clash.upper)).toBe(`[name] jab ladder (${clash.upper})`);
    expect(await name(clash.lower)).toBe(`[name] jab ladder (${clash.lower})`);
    // The same for workouts; their imported first versions are not current.
    expect(await templateNames(ORG, 'wtp_ln_bag1')).toEqual(['Bag day', `[name] bag day (${bags.one})`]);
    expect(await templateNames(ORG, 'wtp_ln_bag2')).toEqual(['Bag work', `[name] bag day (${bags.two})`]);
    // A drill's clash is within its discipline.
    expect(await drillNames(ORG, 'drl_ln_box')).toEqual(['Step box', '[name] step drill']);
    expect(await drillNames(ORG, 'drl_ln_cond')).toEqual(['Step cond', '[name] step drill']);
    // The superseded versions of the slip line drill came out the same and kept no id: nothing current to clash with.
    expect(await drillNames(ORG, 'drl_ln_slip')).toEqual(['Slip line', '[name] slip line', '[name] slip line']);
  });
});
