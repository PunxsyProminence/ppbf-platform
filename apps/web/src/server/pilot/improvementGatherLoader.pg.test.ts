// Real PostgreSQL proof for slice 11's loader (SHADOW_IMPROVE_DESIGN section 5; GO 8227113102 on #3005, PR 2a):
// the REAL loadImprovementGather over the full schema, for one athlete and one target.
//
//   - a refusal (another gym's athlete, a parent, an athlete, the platform owner) and a minor with a limit missing
//     stop before any library row is read (change 9);
//   - two gyms hold the same athlete, behaviour, drill and template ids, and each list holds its own gym's rows only;
//   - the usual list, an option past a limit, an uncoded library, energy and a harder option;
//   - each workout step names the drill version an issue would use (change 5), the newest one when it is ready and
//     the gym's own older drill when it is not;
//   - each drill's detail equals getDrillWithDetail's, read once for the whole set (change 10), never cut short;
//   - one read of the versions: a level another connection adds while the list is read is not in it; limits that are
//     not this athlete's are refused; each gym drill row comes with its own id (App Overwatch's ruling 2 on #3212, D-05,
//     and point 5 of its ruling 1);
//   - the limits the gate is given, and rows of every kind the reads must keep or leave out (App Overwatch's ruling
//     8236278034 on #3213: the outside reviews' L-01 and L-02): a 7-day cap with a hard day, on the day asked; a step
//     stored above its drill's level; a free-text step's words; a retired gym drill; a superseded gym-wide rule; two
//     stop rules, cues and secondary codes on one drill; a retired and a superseded drill with no code; a version that
//     does not exist; a label row of another kind; a retired behaviour key;
//   - earlier work (PR 2b; GO change 1, C-11): the athlete's current executions on the target's exact key, every one,
//     each with its delivery; a corrected row, another key's work, a protocol with no key, another athlete's and
//     another gym's are left out; a row naming no option is counted; a version the gym no longer holds is counted in
//     a note and the list is still given; the work is read in the same snapshot; a workout named only by earlier work
//     is supplied with its current version, and a drill named only by it brings no workouts of its own (change 7).
//
// Spins up the disposable local-only embedded Postgres the other suites use. It NEVER connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

import type { ActorIdentity } from './access';
import type { GatherInput, GatherResult } from './improvementGather';
import { PARKED_DRILL_LINEAGES } from './parkedDrills';

jest.setTimeout(300_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-improvement-gather-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const TEST_DB_NAME = 'ppbf_test_improvement_gather';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const GYM_A = 'org-gather-a';
const GYM_B = 'org-gather-b';
const COACH_A = 'acct-gather-coach-a';
const COACH_B = 'acct-gather-coach-b';
const PARENT_A = 'acct-gather-parent-a';
const ATHLETE_ACCOUNT_A = 'acct-gather-athlete-a';
const OWNER = 'acct-gather-platform-owner';
const MINOR = 'ath-gather-minor';
const NO_LIMITS = 'ath-gather-no-limits';
const NO_CAP = 'ath-gather-no-cap';
const ONLY_IN_B = 'ath-gather-only-in-b';
const CAPPED = 'ath-gather-capped';
// Earlier work: WORKER's executions, one of each kind; OLD_WORKER's include one from before slice 9.
const WORKER = 'ath-gather-work';
const OLD_WORKER = 'ath-gather-old-work';
const KEY = 'bk_gather_jab';
const RETIRED_KEY = 'bk_gather_retired';
const ONLY_IN_B_KEY = 'bk_gather_b_only';
const CODE = 'SK-JAB-01';
const MANY = 40;
// CAPPED's one hard sparring day, and the gym day after it: a 7-day window that holds it. Today's window does not.
const HARD_DAY = '2026-06-10';
const DAY_AFTER = '2026-06-11';

const actor = (accountId: string, organizationId: string, role: ActorIdentity['role'], athleteId: string | null = null): ActorIdentity => ({
  accountId, organizationId, athleteId, role,
});
const coachA = actor(COACH_A, GYM_A, 'coach');
const coachB = actor(COACH_B, GYM_B, 'coach');
const USUAL = { target: { kind: 'behaviour' as const, behaviourKey: KEY }, harderThan: null };

// The tables a gathering read touches, earlier work's included; the limits reads touch none of them.
const GATHER_TABLES = /pilot\.(drill_library|drill_scale_levels|drill_stop_rules|drill_cues|drill_secondary_skills|universal_stop_rules|content_record_labels|drills|drill_easier_links|workout_templates|workout_template_items|behaviour_keys|intervention_executions|intervention_protocols)\b/;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;
let loader: typeof import('./improvementGatherLoader');
let gather: typeof import('./improvementGather');
let pilotDb: typeof import('./db');
let library: typeof import('./drillLibraryV3');
let executions: typeof import('./interventionExecutions');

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

const sql = (text: string, params: unknown[] = []) => db.query(text, params);

async function gym(org: string, coach: string) {
  await sql(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [org]);
  await sql(`insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model) values ($1, 'boxing', 'Boxing', 'striking', 'head_impact')`, [org]);
  await seat(coach, 'coach', org);
}

async function seat(accountId: string, role: string, org: string) {
  await sql(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`, [accountId, role, org]);
  await sql(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)`, [accountId, org, role]);
}

/** A minor (born 2012); with every coach-set limit set, the contact cap at light technical (or every one but the cap). */
async function athlete(org: string, athleteId: string, coach: string, withLimits: boolean, withCap = true) {
  await sql(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Test Athlete', '2012-04-03', 'youth-60', 'active', 'Guardian', true, $3, now(), now())`,
    [org, athleteId, coach],
  );
  if (!withLimits) return;
  for (const [type, valueNumber, valueText, unit] of [
    ['heat_exposure_minutes_per_session', 20, null, 'minutes'],
    ['weight_cut_max_percent_body_weight', 2, null, 'percent_body_weight'],
    ['supervision', null, 'Made-up supervision words', 'text'],
  ] as const) {
    await sql(
      `insert into pilot.athlete_minor_limits (organization_id, limit_id, athlete_id, limit_type, value_number, value_text, unit, note, set_by_account_id, set_by_role)
       values ($1, gen_random_uuid(), $2, $3, $4, $5, $6, '', $7, 'coach')`,
      [org, athleteId, type, valueNumber, valueText, unit, coach],
    );
  }
  if (!withCap) return;
  await sql(
    `insert into pilot.athlete_contact_caps (organization_id, cap_id, athlete_id, highest_allowed_stage, max_hard_open_sessions_per_7_days, note, set_by_account_id, set_by_role)
     values ($1, gen_random_uuid(), $2, 'light_technical', null, '', $3, 'coach')`,
    [org, athleteId, coach],
  );
}

interface DrillOptions {
  lineage?: string; version?: number; superseded?: boolean; retired?: boolean; skill?: string | null; contact?: string;
  levels?: readonly string[]; cue?: string | null; secondary?: readonly string[];
}

/** A library drill version; by default a ready one: A, B and C (B the start, as the table requires), a stop rule of its own and a cue. */
async function drill(org: string, drillId: string, o: DrillOptions = {}) {
  const contact = o.contact ?? 'light_technical';
  await sql(
    `insert into pilot.drill_library
       (organization_id, drill_id, lineage_id, version, superseded_at, name, discipline, category, difficulty, skill_id, contact_level,
        target_behavior, purpose, standard_setup, execution, what_good_looks_like, what_bad_looks_like, active)
     values ($1, $2, $3, $4, $5, $6, 'boxing', 'offense', 'beginner', $7, $8, 'T.', 'P.', 'S.', 'E.', 'G.', 'B.', $9)`,
    [org, drillId, o.lineage ?? drillId, o.version ?? 1, o.superseded ? new Date('2026-12-01T00:00:00Z') : null, `Drill ${drillId}`,
      o.skill === undefined ? CODE : o.skill, contact, !o.retired],
  );
  for (const level of o.levels ?? ['A', 'B', 'C']) {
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
  if (o.cue !== null) {
    await sql(
      `insert into pilot.drill_cues (organization_id, cue_id, drill_id, cue_text, cue_family, focus_type, evidence_note, source_ref)
       values ($1, $2 || '-cue-1', $2, $3, 'guard', 'external', 'note', 'test')`,
      [org, drillId, o.cue ?? 'Hands home after the punch'],
    );
  }
  for (const skill of o.secondary ?? []) {
    await sql('insert into pilot.drill_secondary_skills (organization_id, drill_id, skill_id) values ($1, $2, $3)', [org, drillId, skill]);
  }
}

/** A gym drill of this gym pinning a library version (live unless retired). */
async function runs(org: string, gymDrillId: string, referenceId: string, active = true) {
  await sql(
    `insert into pilot.drills (organization_id, drill_id, name, category, focus, difficulty, active, cues, reference_drill_id)
     values ($1, $2, $2, 'technical', 'focus', 'intermediate', $4, '{"Hands home after the punch"}', $3)`,
    [org, gymDrillId, referenceId, active],
  );
}

/** A workout; a drill step is stored at light technical unless `contact` says otherwise, a free-text step at none. */
async function template(
  org: string, templateId: string, steps: ReadonlyArray<{ drill: string | null; level: string | null; contact?: string }>, superseded = false,
  at: { lineage: string; version: number; supersedes: string | null } = { lineage: templateId, version: 1, supersedes: null },
) {
  await sql(
    `insert into pilot.workout_templates (organization_id, template_id, lineage_id, version, supersedes_template_id, name, session_type, duration_minutes, intent, superseded_at)
     values ($1, $2, $4, $5, $6, $2, 'technical', 30, 'intent', $3)`,
    [org, templateId, superseded ? new Date('2026-12-01T00:00:00Z') : null, at.lineage, at.version, at.supersedes],
  );
  for (const [index, step] of steps.entries()) {
    await sql(
      `insert into pilot.workout_template_items (organization_id, item_id, template_id, ordinal, block, drill_id, free_text_drill, scale_level, contact_level)
       values ($1, $2, $3, $4, 'main', $5, $6, $7, $8)`,
      [org, `${templateId}-${index + 1}`, templateId, index + 1, step.drill, step.drill === null ? 'Skipping' : null, step.level,
        step.contact ?? (step.drill === null ? 'none' : 'light_technical')],
    );
  }
}

async function link(org: string, drillId: string, easierDrillId: string, coach: string) {
  await sql(
    `insert into pilot.drill_easier_links (organization_id, drill_id, easier_drill_id, drill_lineage_id, easier_lineage_id, created_by_account_id, created_by_role)
     values ($1, $2, $3, 'filled', 'by-guard', $4, 'coach')`,
    [org, drillId, easierDrillId, coach],
  );
}

/** A protocol version on a behaviour key or none; by default version 1 of its own lineage. */
async function protocol(
  org: string, protocolId: string, behaviourKey: string | null, coach: string,
  at: { lineage: string; version: number; supersedes: string | null; status: string } = { lineage: protocolId, version: 1, supersedes: null, status: 'active' },
) {
  await sql(
    `insert into pilot.intervention_protocols
       (organization_id, protocol_id, lineage_id, version, supersedes_protocol_id, status, title, target_problem, hypothesis, intervention_description,
        expected_outcome, created_by_account_id, behaviour_key)
     values ($1, $2, $5, $6, $7, $8, 'Made-up protocol', 'P.', 'H.', 'I.', 'E.', $3, $4)`,
    [org, protocolId, coach, behaviourKey, at.lineage, at.version, at.supersedes, at.status],
  );
}

interface Work {
  id: string; athlete: string; coach: string; protocol?: string;
  /** [kind, lineage, version, level]; null is a row from before slice 9, naming none. */
  option: readonly ['drill' | 'workout', string, number, string | null] | null;
  adherence: string; status?: string; started?: boolean;
  /** A correction: the execution this one supersedes, whose lineage it is on. */
  corrects?: string;
  /** Delivered session days, as record_delivery stores them. */
  days?: readonly string[];
}

/** An execution, completed and started unless it says otherwise; a correction is version 2 of what it corrects. */
async function work(org: string, w: Work) {
  const [kind, lineage, version, level] = w.option ?? [null, null, null, null];
  await sql(
    `insert into pilot.intervention_executions
       (organization_id, execution_id, lineage_id, version, supersedes_execution_id, athlete_id, protocol_id, protocol_version,
        recorded_by_account_id, actual_start, status, adherence, deviations, stop_change_reason, correction_reason,
        option_kind, option_lineage_id, option_version, option_demand_level, option_recorded_on, delivered_session_days)
     values ($1, $2, $3, $4, $5, $6, $7, 1, $8, $9, $10, $11, 'Made-up deviation', 'Made-up reason', 'Made-up correction',
             $12, $13, $14, $15, $16, $17::date[])`,
    [org, w.id, w.corrects ?? w.id, w.corrects ? 2 : 1, w.corrects ?? null, w.athlete, w.protocol ?? 'pro-jab', w.coach,
      w.started === false ? null : new Date('2026-06-01T17:00:00Z'), w.status ?? 'completed', w.adherence,
      kind, lineage, version, level, kind === null ? null : '2026-06-01', w.days ?? null],
  );
}

beforeAll(async () => {
  PG_PORT = await freePort();
  serverProcess = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  }) as ChildProcessByStdio<null, Readable, Readable>;
  let stderrOutput = '';
  serverProcess.stderr.on('data', (chunk) => { stderrOutput += String(chunk); });
  await new Promise<void>((resolve, reject) => {
    const rl = readline.createInterface({ input: serverProcess.stdout });
    const timeout = setTimeout(() => {
      rl.close();
      reject(new Error(`Embedded Postgres did not become ready in time. stderr:\n${stderrOutput}`));
    }, 120_000);
    rl.on('line', (line) => {
      if (line.includes('EMBEDDED_PG_READY')) {
        clearTimeout(timeout);
        rl.close();
        resolve();
      }
    });
    serverProcess.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Embedded Postgres exited early (code ${code}). stderr:\n${stderrOutput}`));
    });
  });
  serverProcess.stdout.resume();

  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${TEST_DB_NAME}`);
  await admin.query(`create database ${TEST_DB_NAME}`);
  await admin.end();
  db = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await db.connect();
  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  await (helper.applyFullSchema as (client: Client, opts?: { infraDir?: string }) => Promise<unknown>)(db, { infraDir: INFRA_DIR });

  await gym(GYM_A, COACH_A);
  await gym(GYM_B, COACH_B);
  await seat(PARENT_A, 'parent', GYM_A);
  await seat(ATHLETE_ACCOUNT_A, 'athlete', GYM_A);
  for (const [org, coach] of [[GYM_A, COACH_A], [GYM_B, COACH_B]] as const) {
    await athlete(org, MINOR, coach, true);
    await sql(`insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id) values ($1, $2, 'Jab returns home', $3, $4)`, [org, KEY, CODE, coach]);
  }
  await athlete(GYM_A, NO_LIMITS, COACH_A, false);
  await athlete(GYM_A, NO_CAP, COACH_A, true, false);
  await athlete(GYM_B, ONLY_IN_B, COACH_B, true);
  // CAPPED: a minor whose cap allows controlled sparring, at most 1 hard or open day in 7, with one hard day on HARD_DAY.
  await athlete(GYM_A, CAPPED, COACH_A, true, false);
  await sql(
    `insert into pilot.athlete_contact_caps (organization_id, cap_id, athlete_id, highest_allowed_stage, max_hard_open_sessions_per_7_days, note, set_by_account_id, set_by_role)
     values ($1, gen_random_uuid(), $2, 'controlled_sparring', 1, '', $3, 'coach')`,
    [GYM_A, CAPPED, COACH_A],
  );
  await sql(
    `insert into pilot.sparring_exposure
       (organization_id, exposure_id, activity_id, athlete_id, session_date, segment_number, sparring_type,
        time_under_impact_sec, coach_observed_intensity, coach_observed_head_contact, supervising_coach_account_id)
     values ($1, 'exp-gather-capped', null, $2, $3::date, 1, 'hard', 60, 'firm', 'none', $4)`,
    [GYM_A, CAPPED, HARD_DAY, COACH_A],
  );
  // Reading 1 of #3213: a retired key is still read, since the coach chose the target.
  await sql(`insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, status, created_by_account_id) values ($1, $2, 'Jab returns home, retired', $3, 'retired', $4)`, [GYM_A, RETIRED_KEY, CODE, COACH_A]);
  await sql(`insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id) values ($1, $2, 'Only here', $3, $4)`, [GYM_B, ONLY_IN_B_KEY, CODE, COACH_B]);

  // Gym A. jab: v1, which the gym runs, and a ready v2 whose code is marked a draft. slip: v1, which the gym runs, and
  // a v2 with no demand levels, so not ready. sec: matched through a secondary code. spar: past a minor's contact cap.
  // easy: jab's easier option. hard: records jab as its easier option. plain: no code at all. sec has two of each
  // detail row and a gym drill the gym retired; plain-gone (retired) and plain-old (superseded) have no code and are
  // not current, so they are not counted.
  await drill(GYM_A, 'jab-v1', { lineage: 'jab', superseded: true });
  await drill(GYM_A, 'jab', { lineage: 'jab', version: 2, secondary: ['SK-GUARD-01'] });
  await drill(GYM_A, 'slip-v1', { lineage: 'slip', superseded: true });
  await drill(GYM_A, 'slip', { lineage: 'slip', version: 2, levels: [] });
  await drill(GYM_A, 'sec', { skill: null, secondary: [CODE] });
  await drill(GYM_A, 'spar', { contact: 'controlled_sparring' });
  await drill(GYM_A, 'easy', { skill: 'SK-GUARD-01' });
  await drill(GYM_A, 'hard', { skill: 'SK-CROSS-01' });
  await drill(GYM_A, 'plain', { skill: null });
  await drill(GYM_A, 'plain-gone', { skill: null, retired: true });
  await drill(GYM_A, 'plain-old', { skill: null, superseded: true });
  // No code, current and active, on a hidden drill's lineage (parkedDrills.ts): not counted as uncoded.
  await drill(GYM_A, 'plain-hidden', { skill: null, lineage: Object.keys(PARKED_DRILL_LINEAGES)[0] });
  await sql(
    `insert into pilot.drill_stop_rules (organization_id, stop_rule_id, drill_id, ordinal, condition_text, scope, rule_kind)
     values ($1, 'sec-stop-2', 'sec', 2, 'Stop when the feet cross.', 'universal', 'safety')`,
    [GYM_A],
  );
  await sql(
    `insert into pilot.drill_cues (organization_id, cue_id, drill_id, cue_text, cue_family, focus_type, evidence_note, source_ref)
     values ($1, 'sec-cue-2', 'sec', 'Chin down', 'guard', 'external', 'note', 'test')`,
    [GYM_A],
  );
  await sql('insert into pilot.drill_secondary_skills (organization_id, drill_id, skill_id) values ($1, $2, $3)', [GYM_A, 'sec', 'SK-FEINT-01']);
  await runs(GYM_A, 'g-jab', 'jab-v1');
  await runs(GYM_A, 'g-slip', 'slip-v1');
  await runs(GYM_A, 'g-sec', 'sec', false);
  // hard is on no list of its own: its gym drill is read only because earlier work names it.
  await runs(GYM_A, 'g-hard', 'hard');
  await link(GYM_A, 'jab', 'easy', COACH_A);
  await link(GYM_A, 'hard', 'jab', COACH_A);
  await sql(
    `insert into pilot.content_record_labels (organization_id, target_kind, target_lineage_id, target_version, field_labels, import_id, recorded_by_account_id, recorded_by_role)
     values ($1, 'drill', 'jab', 2, $2::jsonb, 'imp-gather', $3, 'coach')`,
    [GYM_A, JSON.stringify({ skill_id: { draft: { by: 'model' } }, scale_levels: { B: { draft: { by: 'model' } } } }), COACH_A],
  );
  // jab v1 is labelled here and not in gym B, which holds its own (jab, 1): gym B's must stay not checked.
  await sql(
    `insert into pilot.content_record_labels (organization_id, target_kind, target_lineage_id, target_version, field_labels, import_id, recorded_by_account_id, recorded_by_role)
     values ($1, 'drill', 'jab', 1, $2::jsonb, 'imp-gather', $3, 'coach')`,
    [GYM_A, JSON.stringify({ skill_id: { draft: { by: 'model' } } }), COACH_A],
  );
  // A label whose drill id is not its lineage id: the mark is the version's (lineage and version), never the row id's.
  await sql(
    `insert into pilot.content_record_labels (organization_id, target_kind, target_lineage_id, target_version, field_labels, import_id, recorded_by_account_id, recorded_by_role)
     values ($1, 'drill', 'slip', 1, $2::jsonb, 'imp-gather', $3, 'coach')`,
    [GYM_A, JSON.stringify({ skill_id: { draft: { by: 'model' } } }), COACH_A],
  );
  // A label row of another kind on easy's version: it is not a drill's, so easy is still not a draft.
  await sql(
    `insert into pilot.content_record_labels (organization_id, target_kind, target_lineage_id, target_version, field_labels, import_id, recorded_by_account_id, recorded_by_role)
     values ($1, 'workout_template', 'easy', 1, $2::jsonb, 'imp-gather', $3, 'coach')`,
    [GYM_A, JSON.stringify({ skill_id: { draft: { by: 'model' } } }), COACH_A],
  );
  await sql(
    `insert into pilot.universal_stop_rules (organization_id, universal_rule_id, lineage_id, ordinal, condition_text, rule_kind, applies_to_contact_levels)
     values ($1, 'ust_all', 'ust_all', 1, 'Stop for any injury.', 'safety', null),
            ($1, 'ust_spar', 'ust_spar', 2, 'Stop sparring at a standing count.', 'safety', array['controlled_sparring'])`,
    [GYM_A],
  );
  // A withdrawn gym-wide rule and a superseded one, for every level: neither is ever shown as in force.
  await sql(
    `insert into pilot.universal_stop_rules (organization_id, universal_rule_id, lineage_id, ordinal, condition_text, rule_kind, applies_to_contact_levels, active)
     values ($1, 'ust_gone', 'ust_gone', 3, 'A withdrawn rule.', 'safety', null, false)`,
    [GYM_A],
  );
  await sql(
    `insert into pilot.universal_stop_rules (organization_id, universal_rule_id, lineage_id, ordinal, condition_text, rule_kind, applies_to_contact_levels, superseded_at)
     values ($1, 'ust_old', 'ust_old', 4, 'A superseded rule.', 'safety', null, '2026-12-01T00:00:00Z')`,
    [GYM_A],
  );
  await template(GYM_A, 't-jab', [{ drill: 'jab-v1', level: 'B' }, { drill: null, level: null }]);
  await template(GYM_A, 't-slip', [{ drill: 'slip-v1', level: 'A' }]);
  await template(GYM_A, 't-easy', [{ drill: 'easy', level: 'A' }]);
  await template(GYM_A, 't-hard', [{ drill: 'hard', level: 'A' }]);
  await template(GYM_A, 't-plain', [{ drill: 'plain', level: 'A' }]);
  // A step stored above its drill's level: sec is light technical, the step is stored at controlled sparring.
  await template(GYM_A, 't-up', [{ drill: 'sec', level: 'A', contact: 'controlled_sparring' }]);
  // Still active, but superseded: not a current workout, so not read.
  await template(GYM_A, 't-old', [{ drill: 'easy', level: 'A' }], true);
  // t-two: an older version and its current one, both with a step on plain (no code, so on no list of its own).
  await template(GYM_A, 't-two-v1', [{ drill: 'plain', level: 'A' }], true, { lineage: 't-two', version: 1, supersedes: null });
  await template(GYM_A, 't-two', [{ drill: 'plain', level: 'B' }], false, { lineage: 't-two', version: 2, supersedes: 't-two-v1' });
  // The pair filter (R3221-04): work names t-x v1 and t-y v2. t-x v2 and t-y v1 are there and replaced: neither is read.
  for (const lineage of ['t-x', 't-y']) {
    for (const version of [1, 2, 3]) {
      await template(GYM_A, version === 3 ? lineage : `${lineage}-v${version}`, [{ drill: 'plain', level: 'A' }], version < 3,
        { lineage, version, supersedes: version === 1 ? null : version === 2 ? `${lineage}-v1` : `${lineage}-v2` });
    }
  }

  // Earlier work (PR 2b). pro-jab is on KEY, pro-retired on RETIRED_KEY (the same code), pro-none on no key.
  for (const athleteId of [WORKER, OLD_WORKER]) await athlete(GYM_A, athleteId, COACH_A, true);
  await protocol(GYM_A, 'pro-jab', KEY, COACH_A);
  await protocol(GYM_A, 'pro-retired', RETIRED_KEY, COACH_A);
  await protocol(GYM_A, 'pro-none', null, COACH_A);
  // A protocol whose version 1 is on KEY and whose current version 2 is on RETIRED_KEY: work under version 1 is KEY's.
  await protocol(GYM_A, 'pro-moved-v1', KEY, COACH_A, { lineage: 'pro-moved', version: 1, supersedes: null, status: 'superseded' });
  await protocol(GYM_A, 'pro-moved', RETIRED_KEY, COACH_A, { lineage: 'pro-moved', version: 2, supersedes: 'pro-moved-v1', status: 'active' });
  const a = { athlete: WORKER, coach: COACH_A };
  for (const w of [
    { id: 'w-jab2-b', option: ['drill', 'jab', 2, 'B'], adherence: 'delivered_as_planned' },
    // Detail 1 of 8247889925, as 8248499609 restates it: one option, a delivered, an unknown and a not-delivered piece.
    { id: 'w-jab2-b-unk', option: ['drill', 'jab', 2, 'B'], adherence: 'unknown', status: 'in_progress', started: false },
    { id: 'w-jab2-b-not', option: ['drill', 'jab', 2, 'B'], adherence: 'not_delivered' },
    // An older version the gym runs. Stopped work is work too.
    { id: 'w-jab1-a', option: ['drill', 'jab', 1, 'A'], adherence: 'delivered_with_deviations', status: 'stopped' },
    { id: 'w-t-jab', option: ['workout', 't-jab', 1, null], adherence: 'under_delivered' },
    { id: 'w-easy-a', option: ['drill', 'easy', 1, 'A'], adherence: 'not_delivered' },
    // Unknown however it stands, never planned (ruling 8248499609): in progress with no start stored, completed with
    // none, in progress and started, and in progress with no start but session days recorded (the reviews' case).
    { id: 'w-easy-b', option: ['drill', 'easy', 1, 'B'], adherence: 'unknown', status: 'in_progress', started: false },
    { id: 'w-plain-days', option: ['drill', 'plain', 1, 'C'], adherence: 'unknown', status: 'in_progress', started: false, days: ['2026-06-01', '2026-06-02'] },
    { id: 'w-easy-c', option: ['drill', 'easy', 1, 'C'], adherence: 'unknown', started: false },
    { id: 'w-jab2-c', option: ['drill', 'jab', 2, 'C'], adherence: 'unknown', status: 'in_progress' },
    // Versions the gym does not hold (C-11): no foreign key names them.
    { id: 'w-gone', option: ['drill', 'gone-drill', 1, 'A'], adherence: 'delivered_as_planned' },
    { id: 'w-gone-t', option: ['workout', 't-gone', 1, null], adherence: 'delivered_as_planned' },
    // Detail 3: a version the gym holds, at a level it does not have (slip v2 has none).
    { id: 'w-slip-gone', option: ['drill', 'slip', 2, 'C'], adherence: 'delivered_as_planned' },
    // A drill no code or link finds, and a workout none of whose steps is on a drill found.
    { id: 'w-hard', option: ['drill', 'hard', 1, 'A'], adherence: 'delivered_as_planned' },
    { id: 'w-two', option: ['workout', 't-two', 1, null], adherence: 'delivered_as_planned' },
    { id: 'w-x', option: ['workout', 't-x', 1, null], adherence: 'delivered_as_planned' },
    { id: 'w-y', option: ['workout', 't-y', 2, null], adherence: 'delivered_as_planned' },
    // Corrected: the superseded version named sec A; the current one names easy A, not delivered.
    { id: 'w-fix-v1', option: ['drill', 'sec', 1, 'A'], adherence: 'delivered_as_planned', status: 'superseded' },
    { id: 'w-fix', option: ['drill', 'easy', 1, 'A'], adherence: 'not_delivered', corrects: 'w-fix-v1' },
    // Another key's work, and a protocol with no key.
    { id: 'w-other-key', protocol: 'pro-retired', option: ['drill', 'sec', 1, 'B'], adherence: 'delivered_as_planned' },
    { id: 'w-no-key', protocol: 'pro-none', option: ['drill', 'sec', 1, 'C'], adherence: 'delivered_as_planned' },
    // Under the protocol version on KEY, whose lineage's current version is on another key.
    { id: 'w-moved', protocol: 'pro-moved-v1', option: ['drill', 'hard', 1, 'B'], adherence: 'delivered_as_planned' },
  ] as const) await work(GYM_A, { ...a, ...w });
  // OLD_WORKER: a row from before slice 9, and work on WORKER's jab v2 B that is not WORKER's.
  await work(GYM_A, { id: 'w-old', athlete: OLD_WORKER, coach: COACH_A, option: null, adherence: 'delivered_as_planned' });
  await work(GYM_A, { id: 'w-old-jab', athlete: OLD_WORKER, coach: COACH_A, option: ['drill', 'jab', 2, 'B'], adherence: 'delivered_as_planned' });

  // Gym B: the same ids for its own rows (jab, t-jab), a drill only it holds, and twelve more coded drills.
  await drill(GYM_B, 'jab');
  await drill(GYM_B, 'b-only');
  // Gym B's own drill under an id gym A links to, at a contact level past gym A's minor's cap: it must never be read for A.
  await drill(GYM_B, 'easy', { skill: 'SK-GUARD-01', contact: 'controlled_sparring' });
  for (let n = 1; n <= MANY; n += 1) await drill(GYM_B, `many-${String(n).padStart(2, '0')}`, { levels: ['B'] });
  // Gym B's own slip-v1, under an id gym A reads for a step: gym A must read its own.
  await drill(GYM_B, 'slip-v1', { lineage: 'slip', superseded: true, contact: 'controlled_sparring' });
  await template(GYM_B, 't-jab', [{ drill: 'jab', level: 'A' }]);
  await template(GYM_B, 't-b-only', [{ drill: 'b-only', level: 'B' }]);
  // Gym B's WORKER, with work under gym A's ids: pro-jab, and pro-none, which here is on KEY. Gym A must read neither.
  await athlete(GYM_B, WORKER, COACH_B, true);
  await protocol(GYM_B, 'pro-jab', KEY, COACH_B);
  await protocol(GYM_B, 'pro-none', KEY, COACH_B);
  await work(GYM_B, { id: 'w-jab2-b', athlete: WORKER, coach: COACH_B, option: ['drill', 'jab', 1, 'B'], adherence: 'delivered_as_planned' });
  await work(GYM_B, { id: 'w-b-none', athlete: WORKER, coach: COACH_B, protocol: 'pro-none', option: ['drill', 'jab', 1, 'C'], adherence: 'delivered_as_planned' });
  // Gym B's own t-two lineage, under another id than gym A's: gym A's read of the workouts its work names must not find
  // it. Its one step is on a drill gym B's lists never reach, so gym B's lists do not change.
  await template(GYM_B, 't-two-b', [{ drill: 'easy', level: 'A' }], false, { lineage: 't-two', version: 1, supersedes: null });

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(TEST_DB_NAME);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  pilotDb = await import('./db');
  gather = await import('./improvementGather');
  library = await import('./drillLibraryV3');
  executions = await import('./interventionExecutions');
  loader = await import('./improvementGatherLoader');
});

afterAll(async () => {
  await pilotDb?.closePool().catch(() => {});
  await db?.end().catch(() => {});
  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(safetyTimer);
      resolve();
    };
    const safetyTimer = setTimeout(finish, 15_000);
    safetyTimer.unref();
    serverProcess.once('exit', finish);
    serverProcess.kill('SIGTERM');
  });
  await fs.rm(DATA_DIR, { recursive: true, force: true }).catch(() => {});
});

afterEach(() => jest.restoreAllMocks());

/** Runs the loader with every statement it sends recorded, and the input the pure module was given. */
async function traced(run: () => Promise<GatherResult>) {
  jest.restoreAllMocks();
  const texts: string[] = [];
  const record = <F extends (text: string, params?: unknown[]) => Promise<unknown>>(name: 'query' | 'queryOne', real: F) =>
    jest.spyOn(pilotDb, name).mockImplementation(((text: string, params?: unknown[]) => { texts.push(text); return real(text, params); }) as never);
  record('query', pilotDb.query);
  record('queryOne', pilotDb.queryOne);
  const inputs: GatherInput[] = [];
  const real = gather.gatherImprovementOptions;
  jest.spyOn(gather, 'gatherImprovementOptions').mockImplementation((input) => { inputs.push(input); return real(input); });
  const result = await run();
  return { result, texts, input: inputs[0] ?? null, gatheringReads: texts.filter((text) => GATHER_TABLES.test(text)) };
}

type Listed = Extract<GatherResult, { kind: 'listed' }>;
const listed = (result: GatherResult): Listed => {
  if (result.kind !== 'listed') throw new Error(`not listed: ${JSON.stringify(result)}`);
  return result;
};
const keysOf = (rows: Listed['options']) => rows.map((o) => `${o.identity.kind} ${o.identity.lineage} v${o.identity.version} ${o.identity.demandLevel}`).sort();
const option = (result: Listed, kind: string, lineage: string, version: number, level: string | null) =>
  [...result.options, ...result.pastALimit].find((o) => o.identity.kind === kind && o.identity.lineage === lineage
    && o.identity.version === version && o.identity.demandLevel === level);

describe('access and limits come first', () => {
  test.each([
    ['the platform owner', actor(OWNER, GYM_A, 'platform_owner'), MINOR],
    ['a parent', actor(PARENT_A, GYM_A, 'parent'), MINOR],
    ['an athlete', actor(ATHLETE_ACCOUNT_A, GYM_A, 'athlete', MINOR), MINOR],
    ["a coach asking for another gym's athlete", coachA, ONLY_IN_B],
  ])('%s is refused, and no library row is read', async (_name, who, athleteId) => {
    const { result, gatheringReads, input } = await traced(() => loader.loadImprovementGather(who, athleteId, USUAL));
    expect(result).toMatchObject({ kind: 'stopped', reason: 'limits_unavailable' });
    expect([gatheringReads, input]).toEqual([[], null]);
  });

  test('a minor with the limits not set stops the list, and no library row is read', async () => {
    const { result, gatheringReads, input } = await traced(() => loader.loadImprovementGather(coachA, NO_LIMITS, USUAL));
    expect(result).toMatchObject({ kind: 'stopped', reason: 'limits_not_set' });
    if (result.kind !== 'stopped') throw new Error('not stopped');
    expect([...result.missing].sort()).toEqual(['heat_exposure_minutes_per_session', 'highest_allowed_stage', 'supervision', 'weight_cut_max_percent_body_weight']);
    expect([gatheringReads, input]).toEqual([[], null]);
  });

  test('a minor with one limit missing (the contact cap) stops the list too, and no library row is read', async () => {
    const { result, gatheringReads } = await traced(() => loader.loadImprovementGather(coachA, NO_CAP, USUAL));
    expect(result).toEqual({ kind: 'stopped', reason: 'limits_not_set', missing: ['highest_allowed_stage'], unreadable: [] });
    expect(gatheringReads).toEqual([]);
  });

  test('positive control: with every limit set, the same call reads the library', async () => {
    const { result, gatheringReads } = await traced(() => loader.loadImprovementGather(coachA, MINOR, USUAL));
    expect(result.kind).toBe('listed');
    expect(gatheringReads.length).toBeGreaterThan(0);
  });
});

describe("one gym's list", () => {
  test('the usual list: code matches, an easier link and the workouts on them; past a limit under its own heading', async () => {
    const result = listed((await traced(() => loader.loadImprovementGather(coachA, MINOR, USUAL))).result);
    expect(keysOf(result.options)).toEqual([
      'drill easy v1 A', 'drill easy v1 B', 'drill easy v1 C', 'drill jab v2 A', 'drill jab v2 B', 'drill jab v2 C',
      'drill sec v1 A', 'drill sec v1 B', 'drill sec v1 C', 'drill slip v2 null',
      'workout t-easy v1 null', 'workout t-jab v1 null', 'workout t-slip v1 null',
    ]);
    expect(keysOf(result.pastALimit)).toEqual(['drill spar v1 A', 'drill spar v1 B', 'drill spar v1 C', 'workout t-up v1 null']);
    // plain only: plain-gone is retired, plain-old superseded and plain-hidden hidden from the library.
    expect(result.notes).toEqual(expect.arrayContaining([{ note: 'uncoded_drills', count: 1 }]));
    // The athlete has no work: it is read, and no option is known to have been tried.
    expect(result.notes.filter((n) => n.note.startsWith('earlier_work'))).toEqual([]);
    expect(new Set([...result.options, ...result.pastALimit].map((o) => o.earlier.state))).toEqual(new Set(['not_tried_yet']));
    const jab = option(result, 'drill', 'jab', 2, 'B');
    expect(jab?.drill).toMatchObject({ gym: 'runs_another_version', gymVersion: 1, assignable: false, skillCode: { primary: CODE, primaryMark: 'draft' } });
    expect(option(result, 'drill', 'sec', 1, 'A')?.reasons).toEqual([{ via: 'skill_code', code: 'secondary', mark: 'not_checked' }]);
    expect(option(result, 'drill', 'easy', 1, 'A')?.reasons).toEqual([{ via: 'easier_link', easierFor: 'jab' }]);
    expect(option(result, 'drill', 'easy', 1, 'A')?.drill?.gym).toBe('not_in_gym_drills_yet');
    // The gym holds sec and runs none of it.
    expect(option(result, 'drill', 'sec', 1, 'A')?.drill?.gym).toBe('retired_by_gym');
    // easy's only label row is a workout's, not a drill's: easy has no drill label, so its code is not checked, never
    // marked a draft as that row would make it.
    expect(option(result, 'drill', 'easy', 1, 'A')?.drill?.skillCode.primaryMark).toBe('not_checked');
    // ust_gone is withdrawn and ust_old superseded: neither is in force at any level.
    expect(option(result, 'drill', 'spar', 1, 'A')?.drill?.universalStopRules.map((rule) => rule.universal_rule_id)).toEqual(['ust_all', 'ust_spar']);
    expect(jab?.drill?.universalStopRules.map((rule) => rule.universal_rule_id)).toEqual(['ust_all']);
    expect(result.coachSet.supervision).toMatchObject({ words: 'Made-up supervision words' });
    // t-up's one step is on a light drill but stored at controlled sparring: the stored level counts.
    expect(option(result, 'workout', 't-up', 1, null)?.limits.pastLimits).toEqual([
      expect.objectContaining({ limit: 'highest_allowed_stage', highestAllowedStage: 'light_technical', optionLevel: 'controlled_sparring' }),
    ]);
  });

  test('a retired behaviour key is still read: the same list as the active key on the same code (reading 1 of #3213)', async () => {
    const retired = listed(await loader.loadImprovementGather(coachA, MINOR, { target: { kind: 'behaviour', behaviourKey: RETIRED_KEY }, harderThan: null }));
    const usual = listed(await loader.loadImprovementGather(coachA, MINOR, USUAL));
    expect(retired.options.length).toBeGreaterThan(0);
    expect([keysOf(retired.options), keysOf(retired.pastALimit)]).toEqual([keysOf(usual.options), keysOf(usual.pastALimit)]);
  });

  // Answer 2 in 8228971936: the loader's versions equal planTemplateIssue's items, for a step already at the newest
  // version (t-easy), one on an old version (t-jab), and one where the issue keeps the gym's own older drill (t-slip).
  test("each step names the version an issue would: planTemplateIssue's, in all three cases", async () => {
    const { result, input } = await traced(() => loader.loadImprovementGather(coachA, MINOR, USUAL));
    const steps = (lineage: string) => option(listed(result), 'workout', lineage, 1, null)?.workout?.steps
      .map((step) => (step.drill ? `${step.drill.lineage} v${step.drill.version} ${step.drill.gym}` : 'free text'));
    expect(steps('t-easy')).toEqual(['easy v1 not_in_gym_drills_yet']);
    expect(steps('t-jab')).toEqual(['jab v2 runs_another_version', 'free text']);
    expect(steps('t-slip')).toEqual(['slip v1 runs_this_version']);
    expect(option(listed(result), 'workout', 't-jab', 1, null)?.workout?.steps.map((step) => step.freeText)).toEqual([null, 'Skipping']);
    expect(option(listed(result), 'workout', 't-slip', 1, null)?.workout?.steps[0].drill?.skillCode.primaryMark).toBe('draft');
    const issue = await import('./workoutTemplates');
    const cases: Array<[string, string | null, string | null, string | null]> = [];
    for (const templateId of ['t-easy', 't-jab', 't-slip']) {
      const read = await issue.getWorkoutTemplateWithItems(GYM_A, templateId);
      if (!read) throw new Error(`not found: ${templateId}`);
      const planned = (await issue.planTemplateIssue(GYM_A, read.items)).items.map((item) => item.drill_id);
      const named = input?.templates.find((t) => t.lineage_id === templateId)?.items.map((item) => item.drill_id);
      expect([templateId, named]).toEqual([templateId, planned]);
      cases.push([templateId, read.items[0].drill_id, read.items[0].head_drill_id, planned[0]]);
    }
    // The three cases are the three the answer names: at the newest, moved to the newest, kept on the gym's own.
    expect(cases).toEqual([['t-easy', 'easy', 'easy', 'easy'], ['t-jab', 'jab-v1', 'jab', 'jab'], ['t-slip', 'slip-v1', 'slip', 'slip-v1']]);
  });

  test('a harder option: the drills that record the current one as their easier option, its next level, and their workouts', async () => {
    const result = listed((await traced(() => loader.loadImprovementGather(coachA, MINOR, {
      ...USUAL, harderThan: { lineage: 'jab', version: 2, demandLevel: 'A' },
    }))).result);
    expect(keysOf(result.options)).toEqual([
      'drill hard v1 A', 'drill hard v1 B', 'drill hard v1 C', 'drill jab v2 B', 'workout t-hard v1 null', 'workout t-jab v1 null',
    ]);
    expect(option(result, 'drill', 'hard', 1, 'A')?.reasons).toEqual([{ via: 'harder_link' }]);
    expect(option(result, 'drill', 'jab', 2, 'B')?.reasons).toEqual([{ via: 'next_demand_level' }]);
  });

  // Review 2a MED-1: asked of an older version, the lineage's current version is still known. slip is the case where
  // no workout step reads it either: t-slip's step keeps the gym's own slip-v1.
  test('a harder option than an older version: its next level, with the lineage\'s current version named', async () => {
    const result = listed((await traced(() => loader.loadImprovementGather(coachA, MINOR, {
      ...USUAL, harderThan: { lineage: 'slip', version: 1, demandLevel: 'A' },
    }))).result);
    expect(option(result, 'drill', 'slip', 1, 'B')).toMatchObject({
      reasons: [{ via: 'next_demand_level' }], currentVersion: 2, drill: { gym: 'runs_this_version', skillCode: { primaryMark: 'draft' } },
    });
    // slip v2 has no levels: no newer row, and a note says so.
    expect(result.notes).toEqual(expect.arrayContaining([{ note: 'newer_version_level_not_on_drill', lineage: 'slip', version: 2, demandLevel: 'B' }]));
  });

  // Point 2 of ruling 1 (8231072103 on #3212): asked of an older version, the current one is listed at the same next
  // level as its own row. jab v2 is also read as t-jab's issued step, so the lineage read itself is held by the slip
  // case above, not by this one.
  test('a harder option than an older version whose current one has the next level: both listed, the current as newer_version', async () => {
    const result = listed((await traced(() => loader.loadImprovementGather(coachA, MINOR, {
      ...USUAL, harderThan: { lineage: 'jab', version: 1, demandLevel: 'A' },
    }))).result);
    expect(option(result, 'drill', 'jab', 1, 'B')?.reasons).toEqual([{ via: 'next_demand_level' }]);
    expect(option(result, 'drill', 'jab', 2, 'B')?.reasons).toEqual([{ via: 'newer_version' }]);
  });

  test('energy has no skill code: nothing from the library is listed, and the list says so', async () => {
    const result = listed((await traced(() => loader.loadImprovementGather(coachA, MINOR, { target: { kind: 'energy' }, harderThan: null }))).result);
    expect([result.options, result.pastALimit]).toEqual([[], []]);
    expect(result.notes).toEqual(expect.arrayContaining([{ note: 'energy_has_no_skill_code' }, { note: 'earlier_work_cannot_be_identified' }]));
  });

  test('a behaviour or a current drill this gym does not hold is not found', async () => {
    await expect(loader.loadImprovementGather(coachA, MINOR, { target: { kind: 'behaviour', behaviourKey: ONLY_IN_B_KEY }, harderThan: null }))
      .rejects.toMatchObject({ status: 404, code: 'BEHAVIOUR_KEY_NOT_FOUND' });
    await expect(loader.loadImprovementGather(coachA, MINOR, { ...USUAL, harderThan: { lineage: 'b-only', version: 1, demandLevel: 'A' } }))
      .rejects.toMatchObject({ status: 404, code: 'DRILL_NOT_FOUND' });
    // A lineage this gym holds, at a version it does not.
    await expect(loader.loadImprovementGather(coachA, MINOR, { ...USUAL, harderThan: { lineage: 'jab', version: 9, demandLevel: 'A' } }))
      .rejects.toMatchObject({ status: 404, code: 'DRILL_NOT_FOUND' });
  });
});

describe('two gyms with the same ids', () => {
  test("gym B's coach, with the same athlete, behaviour, drill and template ids, gets gym B's rows only, every one of them", async () => {
    const result = listed((await traced(() => loader.loadImprovementGather(coachB, MINOR, USUAL))).result);
    const many = Array.from({ length: MANY }, (_, i) => `drill many-${String(i + 1).padStart(2, '0')} v1 B`);
    expect(keysOf(result.options)).toEqual([
      'drill b-only v1 A', 'drill b-only v1 B', 'drill b-only v1 C', 'drill jab v1 A', 'drill jab v1 B', 'drill jab v1 C', ...many,
      'workout t-b-only v1 null', 'workout t-jab v1 null',
    ]);
    expect(result.pastALimit).toEqual([]);
    expect(result.notes).toEqual(expect.arrayContaining([{ note: 'uncoded_drills', count: 0 }]));
    expect(option(result, 'drill', 'jab', 1, 'A')?.drill).toMatchObject({
      gym: 'not_in_gym_drills_yet', skillCode: { primaryMark: 'not_checked', secondary: [] }, universalStopRules: [],
    });
  });
});

describe('the reads', () => {
  test.each([
    [GYM_A, coachA, ['easy', 'jab', 'sec', 'slip', 'slip-v1', 'spar']],
    [GYM_B, coachB, ['b-only', 'jab', ...Array.from({ length: MANY }, (_, i) => `many-${String(i + 1).padStart(2, '0')}`)]],
  ])("%s: each drill's detail is getDrillWithDetail's, and each detail table is read once for the whole set", async (org, who, ids) => {
    const { input, texts } = await traced(() => loader.loadImprovementGather(who, MINOR, USUAL));
    if (!input) throw new Error('no input');
    expect(input.drills.map((drill) => drill.drill_id).sort()).toEqual(ids);
    // Positive control: gym A's sec has two stop rules, two cues and two secondary codes, so the comparison sees two.
    const sec = input.drills.find((drill) => drill.drill_id === 'sec');
    if (org === GYM_A) expect([sec?.stop_rules.length, sec?.cues.length, sec?.secondary_skills.length]).toEqual([2, 2, 2]);
    for (const drill of input.drills) {
      const full = await library.getDrillWithDetail(org, drill.drill_id);
      if (!full) throw new Error(`not found: ${drill.drill_id}`);
      const pick = (d: typeof drill | typeof full) => ({
        base: [d.drill_id, d.lineage_id, d.version, String(d.superseded_at), d.name, d.discipline, d.skill_id, d.contact_level, d.requires_coach_authorization, d.active],
        levels: d.scale_levels.map((l) => [l.scale_level, l.contact_level, l.authoring_state]),
        stops: d.stop_rules.map((r) => [r.stop_rule_id, r.condition_text, r.rule_kind, r.origin]),
        universal: d.universal_stop_rules.map((r) => [r.universal_rule_id, r.condition_text, r.rule_kind, r.origin]),
        cues: d.cues.map((c) => c.cue_text).sort(),
        secondary: d.secondary_skills.map((s) => s.skill_id),
        drafts: [d.field_drafts?.skill_id, d.field_drafts?.scale_levels],
      });
      expect([drill.drill_id, pick(drill)]).toEqual([drill.drill_id, pick(full)]);
    }
    const batched = (table: string) => texts.filter((text) => text.includes(`from pilot.${table}`) && text.includes('any($2::text[])')).length;
    expect(['drill_scale_levels', 'drill_stop_rules', 'drill_cues', 'drill_secondary_skills'].map(batched)).toEqual([1, 1, 1, 1]);
  });

  // The loader's own label read (through query; the issue rule's go through queryOne, below). The failure is
  // PostgreSQL's own, inside the loader's one snapshot: under its savepoint it does not abort the snapshot, so the reads
  // after it still run (D-05).
  test('a label read that fails gives "not checked" marks, never "not a draft", and the list is still given', async () => {
    jest.restoreAllMocks();
    const real = pilotDb.query;
    jest.spyOn(pilotDb, 'query').mockImplementation(((text: string, params?: unknown[]) => (text.includes('from pilot.content_record_labels')
      ? real('select 1 / 0', []) : real(text, params))) as never);
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    const result = listed(await loader.loadImprovementGather(coachA, MINOR, USUAL));
    const jab = option(result, 'drill', 'jab', 2, 'B');
    expect(jab?.drill).toMatchObject({ skillCode: { primaryMark: 'not_checked' }, levelMarks: [{ level: 'B', mark: 'not_checked' }] });
    expect(log.mock.calls).toEqual([[{ event: 'improvement-gather-field-drafts-read-failed', code: '22012' }]]);
    // The gym's drills are read after the labels: their standing is there, so the snapshot went on.
    expect(jab?.drill?.gym).toBe('runs_another_version');
  });

  // Point 5 of ruling 1 (8231072103 on #3212): the module settles two live gym rows on one version by id, so each row
  // comes with its own. g-jab-2 is a successor of g-jab on the same library version, for this test only. The schema
  // limits only roots (pilot_drills_one_reference_per_org), so a root and its successor, or two successors, can both be
  // live on one version; the loader supplies every row, so any pair is settled. g-sec is retired, and comes too.
  test('every gym drill row of the lineages read comes with its own id, two live rows on one version included', async () => {
    await sql(
      `insert into pilot.drills (organization_id, drill_id, lineage_id, version, supersedes_drill_id, name, category, focus, difficulty, active, cues, reference_drill_id)
       values ($1, 'g-jab-2', 'g-jab', 2, 'g-jab', 'g-jab-2', 'technical', 'focus', 'intermediate', true, '{}', 'jab-v1')`,
      [GYM_A],
    );
    try {
      const { input } = await traced(() => loader.loadImprovementGather(coachA, MINOR, USUAL));
      expect(input?.gymDrills.map((g) => [g.drill_id, g.reference_lineage_id, g.reference_version, g.active, g.cues])).toEqual([
        ['g-jab', 'jab', 1, true, ['Hands home after the punch']], ['g-jab-2', 'jab', 1, true, []],
        ['g-sec', 'sec', 1, false, ['Hands home after the punch']], ['g-slip', 'slip', 1, true, ['Hands home after the punch']],
      ]);
    } finally {
      await sql('delete from pilot.drills where organization_id = $1 and drill_id = $2', [GYM_A, 'g-jab-2']);
    }
  });

  // The issue rule's label read (getDrillWithDetail, for t-jab's and t-slip's steps on an older version) catches its
  // own failure with no savepoint. Inside the snapshot that aborts the transaction: the list is refused, never given
  // with a version it was not read with. The next list, on a fresh transaction, is given (Codex 5103396395).
  test("a failed label read inside the issue rule refuses the list, and the next list is given", async () => {
    jest.restoreAllMocks();
    const realOne = pilotDb.queryOne;
    jest.spyOn(pilotDb, 'queryOne').mockImplementation(((text: string, params?: unknown[]) => (text.includes('from pilot.content_record_labels')
      ? realOne('select 1 / 0', []) : realOne(text, params))) as never);
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    await expect(loader.loadImprovementGather(coachA, MINOR, USUAL)).rejects.toMatchObject({ code: '25P02' });
    expect(log.mock.calls).toEqual(expect.arrayContaining([[expect.objectContaining({ event: 'drill-field-drafts-read-failed', code: '22012' })]]));
    jest.restoreAllMocks();
    expect(listed(await loader.loadImprovementGather(coachA, MINOR, USUAL)).options.length).toBeGreaterThan(0);
  });

  // Change 10, as the PR names it: after slice 1's limit reads, a list of N workouts takes 14 + 2N reads, one more when
  // a step's issued version was not otherwise read, and, for each workout with a step on an older version, 1 + 7 for
  // each newest version the gym neither runs nor retired (resolveStepsToHead: one lifecycle read, one getDrillWithDetail).
  // PR 2b adds one: the athlete's executions, of which this athlete has none.
  test('the reads for N workouts: 15 + 2N, plus the issue rule\'s own for steps on an older version', async () => {
    const b = await traced(() => loader.loadImprovementGather(coachB, MINOR, USUAL));
    expect(b.gatheringReads.length).toBe(15 + 2 * 2);
    const a = await traced(() => loader.loadImprovementGather(coachA, MINOR, USUAL));
    // N = 4 (t-up's step is at sec's newest version); slip-v1 is read for t-slip's step; t-jab and t-slip each name an
    // older version whose newest is read once.
    expect(a.gatheringReads.length).toBe(15 + 2 * 4 + 1 + 2 * (1 + 7));
    const energy = await traced(() => loader.loadImprovementGather(coachA, MINOR, { target: { kind: 'energy' }, harderThan: null }));
    expect(energy.gatheringReads.length).toBe(1);
  });
});

// App Overwatch's ruling 2 (8233317809 on #3212), D-05: all rows from one read of the versions, and limits that are
// this athlete's.
describe('one read of the versions', () => {
  test('a level another connection adds after the first library read is not in the list; a read after the list sees it', async () => {
    jest.restoreAllMocks();
    const real = pilotDb.query;
    let added = false;
    jest.spyOn(pilotDb, 'query').mockImplementation((async (text: string, params?: unknown[]) => {
      if (!added && text.includes('from pilot.drill_easier_links')) {
        added = true;
        await sql(
          `insert into pilot.drill_scale_levels (organization_id, scale_id, drill_id, scale_level, is_starting_point, demand_description, contact_level)
           values ($1, 'scl_slip_mid_B', 'slip', 'B', true, 'Level B.', 'light_technical')`,
          [GYM_A],
        );
      }
      return real(text, params);
    }) as never);
    const inputs: GatherInput[] = [];
    const realGather = gather.gatherImprovementOptions;
    jest.spyOn(gather, 'gatherImprovementOptions').mockImplementation((input) => { inputs.push(input); return realGather(input); });
    try {
      const result = listed(await loader.loadImprovementGather(coachA, MINOR, USUAL));
      expect(added).toBe(true);
      expect(inputs[0]?.drills.find((d) => d.drill_id === 'slip')?.scale_levels).toEqual([]);
      expect(option(result, 'drill', 'slip', 2, null)).toBeDefined();
      expect(option(result, 'drill', 'slip', 2, 'B')).toBeUndefined();
      // Positive control: the level was there to be seen by a read that is not in the snapshot.
      expect((await library.getDrillWithDetail(GYM_A, 'slip'))?.scale_levels.map((level) => level.scale_level)).toEqual(['B']);
    } finally {
      await sql('delete from pilot.drill_scale_levels where organization_id = $1 and scale_id = $2', [GYM_A, 'scl_slip_mid_B']);
    }
  });

  test("limits that are another athlete's are refused before any library row is read", async () => {
    jest.restoreAllMocks();
    const limitsLoader = await import('./improvementLimitsLoader');
    const realLimits = limitsLoader.loadImprovementLimits;
    // NO_LIMITS's list would stop; MINOR's limits are all set, so judged on them it would be given.
    jest.spyOn(limitsLoader, 'loadImprovementLimits').mockImplementation((who, _athleteId, today) => realLimits(who, MINOR, today));
    const texts: string[] = [];
    for (const name of ['query', 'queryOne'] as const) {
      const real = pilotDb[name];
      jest.spyOn(pilotDb, name).mockImplementation(((text: string, params?: unknown[]) => { texts.push(text); return real(text, params); }) as never);
    }
    await expect(loader.loadImprovementGather(coachA, NO_LIMITS, USUAL)).rejects.toThrow('limits_not_this_athlete');
    expect(texts.filter((text) => GATHER_TABLES.test(text))).toEqual([]);
  });
});

// L-01 of the outside review (8236277613 on #3213): the limits the gate is given are the ones read, for the day asked.
describe('the limits the gate is given', () => {
  test("a 7-day cap with a hard day: on the day after it, the sparring drill is past it; in today's window, it is not", async () => {
    const after = await traced(() => loader.loadImprovementGather(coachA, CAPPED, USUAL, DAY_AFTER));
    expect(after.input?.limits.hardOpenDaysIn7).toBe(1);
    const spar = option(listed(after.result), 'drill', 'spar', 1, 'A');
    expect(listed(after.result).pastALimit).toContain(spar);
    expect(spar?.limits.pastLimits).toEqual([{ limit: 'max_hard_open_sessions_per_7_days', limitId: expect.any(String), most: 1 }]);
    // Positive control: the same athlete with today's window, which does not hold HARD_DAY.
    const now = await traced(() => loader.loadImprovementGather(coachA, CAPPED, USUAL));
    expect(now.input?.limits.hardOpenDaysIn7).toBe(0);
    expect(listed(now.result).options).toContain(option(listed(now.result), 'drill', 'spar', 1, 'A'));
    expect(option(listed(now.result), 'drill', 'spar', 1, 'A')?.limits.pastLimits).toEqual([]);
  });
});

// PR 2b (GO 8227113102, change 1; C-11, ruled in by 8231072103 on #3212; the 2b lines of #3212's loader table).
describe('earlier work', () => {
  const none = { delivered: 0, planned: 0, not_delivered: 0, unknown: 0 };
  const recorded = (counts: Partial<typeof none>) => ({ state: 'recorded', ...none, ...counts });
  const vias = (o: Listed['options'][number] | undefined) => o?.reasons.map((reason) => reason.via).sort();

  test("the athlete's current work on this key, each with its delivery; the rest left out, and the list still given", async () => {
    const { result, input } = await traced(() => loader.loadImprovementGather(coachA, WORKER, USUAL));
    const list = listed(result);
    // Nineteen current rows on KEY. sec's three are left out: a superseded version, another key's work and no key's.
    if (input?.earlierWork.state !== 'read') throw new Error(`earlier work not read: ${JSON.stringify(input?.earlierWork)}`);
    expect(input.earlierWork.executions.length).toBe(19);
    expect(input.earlierWork.executions.filter((e) => e.delivery === 'planned')).toEqual([]);
    // w-t-jab delivered t-jab, whose second step is typed in words (ruling 8250883776): the loader passes the typed step on.
    expect(list.notes.filter((n) => n.note.startsWith('earlier_work'))).toEqual([
      { note: 'earlier_work_option_no_longer_held', count: 3 },
      { note: 'earlier_work_planned_or_not_delivered', count: 3 },
      { note: 'earlier_work_step_in_words', count: 1 },
    ]);
    // Detail 2: only the option and the delivery leave the loader; nothing else of the row reaches the list.
    expect(new Set(input.earlierWork.executions.map((e) => Object.keys(e).sort().join()))).toEqual(new Set(['delivery,option']));
    expect(new Set(input.earlierWork.executions.map((e) => Object.keys(e.option ?? {}).sort().join()))).toEqual(new Set(['demandLevel,kind,lineage,version']));
    for (const text of ['Made-up deviation', 'Made-up reason', 'Made-up correction', 'Made-up protocol', 'Test Athlete', 'w-jab2-b', 'pro-jab', '2026-06-01']) {
      expect([text, JSON.stringify(list).includes(text)]).toEqual([text, false]);
    }
    // Detail 1: one option keeps each piece with its own state. Another athlete's and gym B's work is not counted.
    expect(option(list, 'drill', 'jab', 2, 'B')?.earlier).toEqual(recorded({ delivered: 1, unknown: 1, not_delivered: 1 }));
    // Delivered: as planned, with deviations (and stopped), under delivered.
    expect(option(list, 'drill', 'jab', 1, 'A')?.earlier).toEqual(recorded({ delivered: 1 }));
    expect(option(list, 'workout', 't-jab', 1, null)?.earlier).toEqual(recorded({ delivered: 1 }));
    // Not delivered twice (the correction's current version counts, its old one does not), and unknown, three ways.
    expect(option(list, 'drill', 'easy', 1, 'A')?.earlier).toEqual(recorded({ not_delivered: 2 }));
    expect(option(list, 'drill', 'easy', 1, 'B')?.earlier).toEqual(recorded({ unknown: 1 }));
    expect(option(list, 'drill', 'easy', 1, 'C')?.earlier).toEqual(recorded({ unknown: 1 }));
    expect(option(list, 'drill', 'jab', 2, 'C')?.earlier).toEqual(recorded({ unknown: 1 }));
    // sec's left-out rows are not counted. Its options have no work of their own, but w-gone-t delivered a workout
    // version gym A does not hold, whose steps cannot be read: not known, never "not tried yet" (ruling 8248973620).
    const gone = { state: 'not_known', why: 'some_work_names_a_workout_no_longer_held' };
    for (const level of ['A', 'B', 'C']) expect([level, option(list, 'drill', 'sec', 1, level)?.earlier]).toEqual([level, gone]);
    // The older version the gym runs is listed for its work, with its current version beside it.
    expect(vias(option(list, 'drill', 'jab', 1, 'A'))).toEqual(['earlier_work']);
    expect(vias(option(list, 'drill', 'jab', 2, 'A'))).toEqual(['newer_version', 'skill_code']);
    expect(option(list, 'drill', 'jab', 1, 'A')?.drill?.gym).toBe('runs_this_version');
    // Gym B's work names jab v1 B: never here.
    expect(option(list, 'drill', 'jab', 1, 'B')).toBeUndefined();
    // A drill only earlier work names is read and listed for it, and brings none of its workouts (change 7).
    expect(vias(option(list, 'drill', 'hard', 1, 'A'))).toEqual(['earlier_work']);
    expect(option(list, 'drill', 'hard', 1, 'A')?.earlier).toEqual(recorded({ delivered: 1 }));
    expect(option(list, 'drill', 'hard', 1, 'A')?.drill?.gym).toBe('runs_this_version');
    expect(option(list, 'workout', 't-hard', 1, null)).toBeUndefined();
    // Work is on the key of the protocol version it names, not of that lineage's current version.
    expect(option(list, 'drill', 'hard', 1, 'B')?.earlier).toEqual(recorded({ delivered: 1 }));
    // A workout only earlier work names: its version and its lineage's current one are supplied, with their steps.
    expect(vias(option(list, 'workout', 't-two', 1, null))).toEqual(['earlier_work']);
    expect(vias(option(list, 'workout', 't-two', 2, null))).toEqual(['newer_version']);
    // Only gym A's t-two rows: gym B's t-two-b is never read.
    expect(input.templates.filter((t) => t.lineage_id === 't-two').map((t) => t.version).sort()).toEqual([1, 2]);
    // More than one workout only work names, each read as a (lineage, version) pair: t-x v2 and t-y v1 are not.
    const versionsOf = (lineage: string) => input.templates.filter((t) => t.lineage_id === lineage).map((t) => t.version).sort();
    expect([versionsOf('t-x'), versionsOf('t-y')]).toEqual([[1, 3], [2, 3]]);
    for (const [lineage, version] of [['t-x', 1], ['t-y', 2]] as const) {
      expect([lineage, vias(option(list, 'workout', lineage, version, null)), option(list, 'workout', lineage, version, null)?.earlier])
        .toEqual([lineage, ['earlier_work'], recorded({ delivered: 1 })]);
      expect([lineage, vias(option(list, 'workout', lineage, 3, null))]).toEqual([lineage, ['newer_version']]);
    }
    expect(input?.templates.filter((t) => t.lineage_id === 't-two').map((t) => [t.version, t.items.map((i) => [i.drill_lineage_id, i.scale_level])]))
      .toEqual(expect.arrayContaining([[1, [['plain', 'A']]], [2, [['plain', 'B']]]]));
    // The plain drill, a step of both, is not listed for it: only plain C, for its own work, which had sessions
    // delivered and no start stored. It shows, as unknown.
    expect(keysOf([...list.options, ...list.pastALimit]).filter((key) => key.startsWith('drill plain'))).toEqual(['drill plain v1 C']);
    expect(vias(option(list, 'drill', 'plain', 1, 'C'))).toEqual(['earlier_work']);
    expect(option(list, 'drill', 'plain', 1, 'C')?.earlier).toEqual(recorded({ unknown: 1 }));
    // Detail 3: work at a level slip v2 does not have is in the note and not listed. slip v2 has no level left, so its
    // own option says it was done before, at a level it no longer has (ruling 8248499609), never "not tried yet".
    expect(option(list, 'drill', 'slip', 2, 'C')).toBeUndefined();
    expect(option(list, 'drill', 'slip', 2, null)?.earlier).toEqual({ state: 'not_known', why: 'done_at_a_level_no_longer_held', ...none, delivered: 1 });
  });

  test("another key's work counts for that key only; a row naming no option is counted, and nothing is then 'not tried yet'", async () => {
    const retired = listed((await traced(() => loader.loadImprovementGather(coachA, WORKER, { ...USUAL, target: { kind: 'behaviour', behaviourKey: RETIRED_KEY } }))).result);
    expect(option(retired, 'drill', 'sec', 1, 'B')?.earlier).toEqual(recorded({ delivered: 1 }));
    expect(option(retired, 'drill', 'jab', 2, 'B')?.earlier).toEqual({ state: 'not_tried_yet' });
    // w-moved's protocol version is on KEY: under RETIRED_KEY, the key of its lineage's current version, it is not work.
    expect(option(retired, 'drill', 'hard', 1, 'B')).toBeUndefined();
    expect(retired.notes.filter((n) => n.note.startsWith('earlier_work'))).toEqual([]);

    const old = listed((await traced(() => loader.loadImprovementGather(coachA, OLD_WORKER, USUAL))).result);
    expect(old.notes.filter((n) => n.note.startsWith('earlier_work'))).toEqual([{ note: 'earlier_work_names_no_option', count: 1 }]);
    expect(option(old, 'drill', 'jab', 2, 'B')?.earlier).toEqual(recorded({ delivered: 1 }));
    expect(option(old, 'drill', 'jab', 2, 'A')?.earlier).toEqual({ state: 'not_known', why: 'some_work_names_no_option' });
  });

  test("gym B's coach, for the athlete with gym A's ids, gets gym B's work only", async () => {
    const b = listed((await traced(() => loader.loadImprovementGather(coachB, WORKER, USUAL))).result);
    expect(option(b, 'drill', 'jab', 1, 'B')?.earlier).toEqual(recorded({ delivered: 1 }));
    expect(option(b, 'drill', 'jab', 1, 'C')?.earlier).toEqual(recorded({ delivered: 1 }));
    expect(option(b, 'drill', 'jab', 1, 'A')?.earlier).toEqual({ state: 'not_tried_yet' });
    expect(b.notes.filter((n) => n.note.startsWith('earlier_work'))).toEqual([]);
  });

  test('work another connection records after the snapshot began is not in the list; a read after the list sees it', async () => {
    jest.restoreAllMocks();
    const real = pilotDb.query;
    let added = false;
    jest.spyOn(pilotDb, 'query').mockImplementation((async (text: string, params?: unknown[]) => {
      if (!added && text.includes('from pilot.intervention_executions e')) {
        added = true;
        await work(GYM_A, { id: 'w-late', athlete: WORKER, coach: COACH_A, option: ['drill', 'sec', 1, 'A'], adherence: 'delivered_as_planned' });
      }
      return real(text, params);
    }) as never);
    try {
      const result = listed(await loader.loadImprovementGather(coachA, WORKER, USUAL));
      expect(added).toBe(true);
      // Seen, it would be recorded: unseen, sec A is as w-gone-t leaves it.
      expect(option(result, 'drill', 'sec', 1, 'A')?.earlier).toEqual({ state: 'not_known', why: 'some_work_names_a_workout_no_longer_held' });
      // Positive control: the row was there to be seen by a read that is not in the snapshot.
      jest.restoreAllMocks();
      expect((await executions.listExecutions(GYM_A, WORKER)).map((row) => row.execution_id)).toContain('w-late');
    } finally {
      await sql('delete from pilot.intervention_executions where organization_id = $1 and execution_id = $2', [GYM_A, 'w-late']);
    }
  });

  test("one row of another athlete's among this athlete's own is refused too", async () => {
    jest.restoreAllMocks();
    const realList = executions.listExecutions;
    jest.spyOn(executions, 'listExecutions').mockImplementation(async (org, athleteId) =>
      [...await realList(org, athleteId), ...(await realList(org, OLD_WORKER)).slice(0, 1)]);
    await expect(loader.loadImprovementGather(coachA, WORKER, USUAL)).rejects.toThrow('executions_not_this_athlete');
  });

  test('an adherence that is not one is refused, never read as unknown', async () => {
    jest.restoreAllMocks();
    const realList = executions.listExecutions;
    jest.spyOn(executions, 'listExecutions').mockImplementation(async (org, athleteId) =>
      (await realList(org, athleteId)).map((row) => ({ ...row, adherence: 'made_up' as never })));
    await expect(loader.loadImprovementGather(coachA, WORKER, USUAL)).rejects.toThrow('execution_adherence_not_known');
  });

  // Ruling 8248499609: "not tried yet" must never come from a read that couldn't look.
  test('with no behaviour key column to read, the list is refused: it never says "not tried yet"', async () => {
    await sql('alter table pilot.intervention_protocols rename column behaviour_key to behaviour_key_moved');
    try {
      await expect(loader.loadImprovementGather(coachA, WORKER, USUAL)).rejects.toThrow(/behaviour_key/);
    } finally {
      await sql('alter table pilot.intervention_protocols rename column behaviour_key_moved to behaviour_key');
    }
    // Positive control: with the column back, the work is read.
    expect(option(listed(await loader.loadImprovementGather(coachA, WORKER, USUAL)), 'drill', 'jab', 2, 'B')?.earlier)
      .toEqual(recorded({ delivered: 1, unknown: 1, not_delivered: 1 }));
  });

  test('the work is read inside the snapshot: repeatable read, read only', async () => {
    jest.restoreAllMocks();
    const real = pilotDb.query;
    const seen: unknown[] = [];
    jest.spyOn(pilotDb, 'query').mockImplementation((async (text: string, params?: unknown[]) => {
      if (text.includes('from pilot.intervention_executions e')) {
        seen.push(...await real(`select current_setting('transaction_isolation') as isolation, current_setting('transaction_read_only') as read_only`));
      }
      return real(text, params);
    }) as never);
    expect(listed(await loader.loadImprovementGather(coachA, WORKER, USUAL)).options.length).toBeGreaterThan(0);
    expect(seen).toEqual([{ isolation: 'repeatable read', read_only: 'on' }]);
  });

  test("work that is not this athlete's is refused, and nothing is listed", async () => {
    jest.restoreAllMocks();
    const realList = executions.listExecutions;
    jest.spyOn(executions, 'listExecutions').mockImplementation((org) => realList(org, OLD_WORKER));
    await expect(loader.loadImprovementGather(coachA, WORKER, USUAL)).rejects.toThrow('executions_not_this_athlete');
    // Positive control: the athlete's own work is listed.
    jest.restoreAllMocks();
    expect(listed(await loader.loadImprovementGather(coachA, WORKER, USUAL)).options.length).toBeGreaterThan(0);
  });
});
