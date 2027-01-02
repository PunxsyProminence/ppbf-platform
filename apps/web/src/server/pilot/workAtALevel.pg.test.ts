// Real PostgreSQL proof of ALGO-IMPROVE slice 14b-1 (issue #3005, GO 8302087470, on Overwatch's ruling 8299864730: a
// drill issued at a higher level gets that level's stop rules and that level's medical check):
//
//   - the two writers of a single drill store the level, and refuse one the drill does not have;
//   - a restricted athlete is refused sparring work when it is the level that spars, when the work is given out and when
//     it is logged, for a single drill and for a workout's step; and nobody is refused who is not refused today;
//   - opened work shows the gym's stop rules for its level too, each once, to the athlete, the parent and the coach;
//   - the exposure totals count a single drill at its level's contact;
//   - on a caller's transaction everything is that transaction's: kept or gone with it, and never waiting for another;
//   - today's own routes pass no level: one that is sent is not stored.
//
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
import { Client, type PoolClient } from 'pg';

import type { DrillScaleLevel } from './drillLibraryV3';
import { PILOT_SESSION_COOKIE } from './env';

jest.setTimeout(180_000);

const SCRIPTS = path.resolve(__dirname, '../../../scripts');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const DATA_DIR = path.join(os.tmpdir(), `ppbf-work-at-a-level-pgdata-${process.pid}-${Date.now()}`);
const DB_NAME = `ppbf_work_at_a_level_${process.pid}`;
// ts-jest would rewrite a literal import() of an .mjs to require().
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<Record<string, unknown>>;

const GYM = 'org-wl-a';
const OTHER_GYM = 'org-wl-b';
const COACH = 'acct-wl-coach';
const OTHER_COACH = 'acct-wl-coach-b';
/** The athlete who signs in, and whose parent does. */
const ATHLETE = 'ath-wl-1';

type Row = Record<string, unknown>;
let server: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;
let pilotDb: typeof import('./db');
let progression: typeof import('./progression');
let cards: typeof import('./coachCards');
let templates: typeof import('./workoutTemplates');
let exposure: typeof import('./athleteDrillExposure');
const sql = async (text: string, params: unknown[] = []): Promise<Row[]> => (await db.query(text, params)).rows;

/** A library drill, the gym's own drill made from it, and the contact level of each of its levels. */
async function addDrill(name: string, contact: string, levels: Partial<Record<DrillScaleLevel, string>>, org = GYM): Promise<void> {
  await sql(
    `insert into pilot.drill_library (organization_id, drill_id, lineage_id, version, name, discipline, category, difficulty, skill_id, contact_level,
        target_behavior, purpose, standard_setup, execution, what_good_looks_like, what_bad_looks_like, active)
     values ($1, $2, $2, 1, $2, 'boxing', 'offense', 'beginner', 'SK-WL-01', $3, 'T.', 'P.', 'S.', 'E.', 'G.', 'B.', true)`, [org, `lib-${name}`, contact]);
  for (const [level, at] of Object.entries(levels)) {
    await sql(
      `insert into pilot.drill_scale_levels (organization_id, scale_id, drill_id, scale_level, is_starting_point, demand_description, contact_level)
       values ($1, $2, $3, $4, $4 = 'B', 'Level.', $5)`, [org, `scl-${name}-${level}`, `lib-${name}`, level, at]);
  }
  await sql(
    `insert into pilot.drills (organization_id, drill_id, name, category, focus, cues, reference_drill_id) values ($1, $2, $2, 'footwork', 'Focus.', '{cue}', $3)`,
    [org, `gym-${name}`, `lib-${name}`]);
}
/** A workout of one step, this drill at this level, its own contact level said as none. */
async function addWorkout(name: string, level: DrillScaleLevel | null): Promise<void> {
  const template = `wt-${name}-${level ?? 'none'}`;
  await sql(
    `insert into pilot.workout_templates (organization_id, template_id, lineage_id, name, session_type, difficulty, age_band, active, duration_minutes, intent)
     values ($1, $2, $2, $2, 'technical', 'intermediate', 'any', true, 45, 'Made-up intent')`, [GYM, template]);
  await sql(
    `insert into pilot.workout_template_items (organization_id, item_id, template_id, ordinal, block, drill_id, scale_level, duration_minutes, contact_level)
     values ($1, $2, $3, 1, 'technical', $4, $5, 10, 'none')`, [GYM, `wti-${template}`, template, `lib-${name}`, level]);
}
async function addAthlete(athlete: string = `ath-wl-${randomUUID()}`, org = GYM): Promise<string> {
  await sql(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Fixture Athlete', '2012-04-03', 'fixture', 'active', 'Fixture', true, $3, now(), now())`, [org, athlete, org === GYM ? COACH : OTHER_COACH]);
  return athlete;
}
const restrict = (athlete: string, org = GYM) => sql(
  `insert into pilot.medical_restrictions (organization_id, restriction_id, athlete_id, source, loss_of_consciousness, start_date, minimum_end_date, recorded_by_account_id, recorded_by_role)
   values ($1, gen_random_uuid(), $2, 'training_knockout_or_concussion', 'none', current_date - 2, current_date + 30, $3, 'coach')`, [org, athlete, org === GYM ? COACH : OTHER_COACH]);
async function addGap(athlete: string): Promise<string> {
  const gap = `gap-${randomUUID()}`;
  await sql(`insert into pilot.progression_gaps (gap_id, organization_id, athlete_id, coach_account_id, gap_type, gap_description, detected_from)
    values ($1, $2, $3, $4, 'technique', 'Made-up gap', 'coach_observation')`, [gap, GYM, athlete, COACH]);
  return gap;
}

interface Work { drill?: string; level?: DrillScaleLevel | null; client?: PoolClient; org?: string }
const onGap = async (athlete: string, { drill = 'gym-jab', level, client }: Work = {}) => progression.assignDrill({
  organizationId: GYM, gapId: await addGap(athlete), athleteId: athlete, assignedByAccountId: COACH, drillId: drill, ...(level === undefined ? {} : { demandLevel: level }),
}, client);
const onCard = (athlete: string, { drill = 'gym-jab', level, client, org = GYM }: Work = {}) => cards.issueCoachCard({
  organizationId: org, athleteId: athlete, assignedByAccountId: org === GYM ? COACH : OTHER_COACH, drillId: drill, ...(level === undefined ? {} : { demandLevel: level }),
}, client);
const WRITERS: Array<[string, (athlete: string, work?: Work) => Promise<Row>]> = [
  ['on a gap', async (athlete, work) => ({ ...await onGap(athlete, work) })], ['as a coach\'s card', async (athlete, work) => ({ ...await onCard(athlete, work) })]];
const workout = (athlete: string, templateId: string, client?: PoolClient, requestKey: string | null = null) => templates.issueWorkoutTemplate({
  organizationId: GYM, templateId, athleteId: athlete, actorAccountId: COACH, actorRole: 'coach', requestKey }, client);
/** The one step's assignment id, of a workout that was issued. */
async function stepOf(issued: ReturnType<typeof workout>): Promise<string> {
  const result = await issued;
  if (result.outcome !== 'issued') throw new Error(`not issued: ${JSON.stringify(result)}`);
  return result.steps[0].assignment.assignment_id;
}
const log = (athlete: string, assignment: unknown) => progression.recordCompletion({ organizationId: GYM, athleteId: athlete, assignmentId: String(assignment), repsCompleted: 5 });
const workOf = (athlete: string) => sql(`select * from pilot.drill_assignments where athlete_id = $1`, [athlete]);

/** The refusal's code, or null when it went through. */
const codeOf = (work: Promise<unknown>): Promise<unknown> => work.then(() => null, (error: { code?: string }) => error.code ?? error);
const RESTRICTED = 'MEDICAL_RESTRICTION';

/** In one transaction on a client of the pool, kept or given up at the end. */
async function inTransaction<T>(keep: boolean, work: (client: PoolClient) => Promise<T>): Promise<T> {
  let answer: T | undefined;
  await pilotDb.withTransaction(async (client) => {
    answer = await work(client);
    if (!keep) throw new Error('given up');
  }).catch((error: Error) => { if (error.message !== 'given up') throw error; });
  return answer as T;
}

type Handler = (request: NextRequest) => Promise<Response>;
const routes: Record<'instruction' | 'assignments' | 'cards' | 'workouts', Handler> = {} as never;
type Person = 'coach' | 'athlete' | 'parent';
async function send(route: keyof typeof routes, person: Person, query: string, body?: Row): Promise<{ status: number; body: Row }> {
  const response = await routes[route](new NextRequest(`http://localhost/api/pilot/${route}${query}`, {
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}), headers: { 'content-type': 'application/json', cookie: `${PILOT_SESSION_COOKIE}=session-${person}` } }));
  return { status: response.status, body: await response.json() as Row };
}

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

  const people: Array<[string, string, string, string]> = [[COACH, 'coach', GYM, 'coach'], ['acct-wl-athlete', 'athlete', GYM, 'athlete'],
    ['acct-wl-parent', 'parent', GYM, 'parent'], [OTHER_COACH, 'coach', OTHER_GYM, 'coach-b']];
  for (const org of [GYM, OTHER_GYM]) {
    await sql(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [org]);
    await sql(`insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model) values ($1, 'boxing', 'Boxing', 'striking', 'head_impact')`, [org]);
  }
  for (const [account, role, org, session] of people) {
    await sql(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`, [account, role, org]);
    await sql('insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)', [account, org, role]);
    await sql(`insert into pilot.session_tokens (token_hash, account_id, organization_id, expires_at, sign_in_method) values ($1, $2, $3, now() + interval '1 day', 'microsoft')`,
      [createHash('sha256').update(`session-${session}`).digest('hex'), account, org]);
  }
  await addAthlete(ATHLETE);
  await sql(`update pilot.accounts set athlete_id = $1 where account_id = 'acct-wl-athlete'`, [ATHLETE]);
  await sql(`insert into pilot.parents (organization_id, parent_id, account_id, full_name) values ($1, 'par-wl', 'acct-wl-parent', 'Fixture Parent')`, [GYM]);
  await sql(`insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete) values ($1, 'par-wl', $2, 'parent')`, [GYM, ATHLETE]);

  // Light work whose level C spars; the other gym wrote the same C without sparring.
  await addDrill('jab', 'light_technical', { A: 'none', B: 'light_technical', C: 'controlled_sparring' });
  await addDrill('jab', 'light_technical', { A: 'none', B: 'light_technical', C: 'conditioned' }, OTHER_GYM);
  await addDrill('two', 'light_technical', { A: 'none', B: 'light_technical' });
  // The other gym has a level of it that this one does not.
  await addDrill('two', 'light_technical', { A: 'none', B: 'light_technical', C: 'controlled_sparring' }, OTHER_GYM);
  await addDrill('spar', 'open_sparring', { A: 'none', B: 'open_sparring' });
  await addDrill('free', 'light_technical', { A: 'none', B: 'open_sparring' });
  await sql(`insert into pilot.drills (organization_id, drill_id, name, category, focus, cues, active) values
    ($1, 'gym-own', 'gym-own', 'footwork', 'Focus.', '{cue}', true), ($1, 'gym-old', 'gym-old', 'footwork', 'Focus.', '{cue}', false)`, [GYM]);
  for (const [name, level] of [['jab', 'C'], ['jab', 'B'], ['jab', null], ['two', 'C'], ['spar', 'A']] as const) await addWorkout(name, level);
  for (const [id, text, at] of [['every', 'Every drill.', null], ['light', 'Light work.', ['light_technical']], ['both', 'Light work and sparring.', ['light_technical', 'controlled_sparring']],
    ['spar', 'Sparring.', ['controlled_sparring', 'open_sparring']], ['open', 'Open sparring.', ['open_sparring']], ['none', 'No contact.', ['none']],
    // Only the other gym's C is at this level.
    ['fit', 'Conditioned contact.', ['conditioned']]] as const) {
    await sql(`insert into pilot.universal_stop_rules (organization_id, universal_rule_id, lineage_id, ordinal, condition_text, rule_kind, applies_to_contact_levels)
      select $1, $2, $2, count(*) + 1, $3, 'safety', $4 from pilot.universal_stop_rules`, [GYM, `ust_${id}`, text, at]);
  }

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionString(DB_NAME);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  pilotDb = await import('./db');
  progression = await import('./progression');
  cards = await import('./coachCards');
  templates = await import('./workoutTemplates');
  exposure = await import('./athleteDrillExposure');
  routes.instruction = (await import('@/app/api/pilot/progression/drill-instruction/route')).GET;
  routes.assignments = (await import('@/app/api/pilot/progression/assignments/route')).POST;
  routes.cards = (await import('@/app/api/pilot/coach/cards/route')).POST;
  routes.workouts = (await import('@/app/api/pilot/workout-templates/issue/route')).POST;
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

describe.each(WRITERS)('a single drill given out %s', (name, give) => {
  test('keeps its level, says it back, and has none when none was asked for', async () => {
    const athlete = await addAthlete();
    for (const level of ['A', 'B', 'C', null, undefined] as const) {
      const given = await give(athlete, { level });
      const [stored] = await sql('select demand_level, drill_id from pilot.drill_assignments where assignment_id = $1', [given.assignment_id]);
      expect([level, stored, given.demand_level ?? null]).toEqual([level, { demand_level: level ?? null, drill_id: 'gym-jab' }, level ?? null]);
    }
  });

  test('at a level the drill does not have is refused and nothing is written, and a retired drill is still said as retired', async () => {
    const athlete = await addAthlete();
    for (const [drill, code] of [['gym-two', 'DRILL_LEVEL_NOT_THERE'], ['gym-own', 'DRILL_LEVEL_NOT_THERE'], ['gym-old', 'DRILL_NOT_ASSIGNABLE'], ['no-such-drill', 'DRILL_NOT_ASSIGNABLE']]) {
      expect([drill, await codeOf(give(athlete, { drill, level: 'C' }))]).toEqual([drill, code]);
      expect([drill, await codeOf(inTransaction(true, (client) => give(athlete, { drill, level: 'C', client })))]).toEqual([drill, code]);
    }
    expect(await workOf(athlete)).toEqual([]);
    expect(await sql('select distinct status from pilot.progression_gaps where athlete_id = $1', [athlete])).toEqual(name === 'on a gap' ? [{ status: 'identified' }] : []);
  });

  test('a restricted athlete is refused it where the drill or the level spars, and nowhere else', async () => {
    const athlete = await addAthlete();
    await restrict(athlete);
    for (const [drill, level, refused] of [['gym-jab', 'C', true], ['gym-jab', 'B', false], ['gym-jab', 'A', false], ['gym-jab', null, false],
      ['gym-spar', 'A', true], ['gym-spar', 'B', true], ['gym-spar', null, true], ['gym-two', 'B', false], ['gym-own', null, false],
      ['gym-free', 'B', true], ['gym-free', 'A', false], ['gym-free', null, false]] as const) {
      expect([drill, level, await codeOf(give(athlete, { drill, level }))]).toEqual([drill, level, refused ? RESTRICTED : null]);
    }
    // And one who is not restricted is given all of it.
    const free = await addAthlete();
    for (const [drill, level] of [['gym-jab', 'C'], ['gym-spar', 'A'], ['gym-spar', null], ['gym-free', 'B']] as const) expect(await codeOf(give(free, { drill, level }))).toBeNull();
  });

  test('on the caller\'s transaction it is kept or gone with it, and a gap is marked as worked on, there and on its own', async () => {
    const gapsOf = async (athlete: string) => (await sql('select status from pilot.progression_gaps where athlete_id = $1', [athlete])).map((gap) => gap.status).sort();
    const athlete = await addAthlete();
    await inTransaction(false, (client) => give(athlete, { level: 'C', client }));
    expect(await workOf(athlete)).toEqual([]);
    const before = await gapsOf(athlete);
    await inTransaction(true, (client) => give(athlete, { level: 'C', client }));
    expect(await workOf(athlete)).toEqual([expect.objectContaining({ demand_level: 'C' })]);
    await give(athlete, { level: 'C' });
    expect([before, await gapsOf(athlete)]).toEqual(name === 'on a gap' ? [['identified'], ['assigned', 'assigned', 'identified']] : [[], []]);
  });
});

test('the level is this gym\'s own: the other gym wrote the same one without sparring', async () => {
  const athlete = await addAthlete();
  await addAthlete(athlete, OTHER_GYM);
  for (const org of [GYM, OTHER_GYM]) await restrict(athlete, org);
  expect(await codeOf(onCard(athlete, { level: 'C' }))).toBe(RESTRICTED);
  expect(await codeOf(onCard(athlete, { level: 'C', org: OTHER_GYM }))).toBeNull();
});

describe('a workout\'s step', () => {
  test('counts at its level for the medical check, and the level stays on the step, not on the assignment', async () => {
    const [athlete, free] = [await addAthlete(), await addAthlete()];
    await restrict(athlete);
    expect(await codeOf(workout(athlete, 'wt-jab-C'))).toBe(RESTRICTED);
    expect(await workOf(athlete)).toEqual([]);
    for (const template of ['wt-jab-B', 'wt-jab-none']) expect([template, await codeOf(workout(athlete, template))]).toEqual([template, null]);
    const step = await stepOf(workout(free, 'wt-jab-C'));
    expect(await sql('select a.demand_level, s.scale_level from pilot.drill_assignments a join pilot.workout_issue_steps s using (organization_id, assignment_id) where assignment_id = $1', [step]))
      .toEqual([{ demand_level: null, scale_level: 'C' }]);
  });

  test('brings the athlete\'s app notes when it spars only at its level, kept under the workout; below that, none', async () => {
    for (const [template, notes] of [['wt-jab-C', true], ['wt-jab-B', false], ['wt-jab-none', false], ['wt-spar-A', true]] as const) {
      const athlete = await addAthlete();
      const { status, body } = await send('workouts', 'coach', '', { template_id: template, athlete_id: athlete });
      const keys = (body.app_notes as { notes: Array<{ key: string }> } | undefined)?.notes.map((note) => note.key);
      expect([template, status, 'app_notes' in body, keys?.includes('no_current_physical')]).toEqual([template, 201, notes, notes ? true : undefined]);
      expect(await sql('select distinct source_kind, source_id from pilot.app_note_events where athlete_id = $1', [athlete]))
        .toEqual(notes ? [{ source_kind: 'workout_issue', source_id: body.issue_id }] : []);
    }
  });

  test('each step is judged at its own level, one drill twice and a drill the issue brings in included', async () => {
    await addWorkout('jab', 'A');
    await sql(`insert into pilot.workout_template_items (organization_id, item_id, template_id, ordinal, block, drill_id, scale_level, duration_minutes, contact_level)
      values ($1, 'wti-second', 'wt-jab-A', 2, 'technical', 'lib-jab', 'C', 10, 'none')`, [GYM]);
    await addDrill('new', 'light_technical', { A: 'none', B: 'controlled_sparring', C: 'controlled_sparring' });
    await sql(`delete from pilot.drills where organization_id = $1 and drill_id = 'gym-new'`, [GYM]);
    await sql(`insert into pilot.drill_cues (organization_id, cue_id, drill_id, cue_text, cue_family, focus_type, evidence_note, source_ref)
      values ($1, 'cue-new', 'lib-new', 'Made-up cue', 'guard', 'external', 'note', 'test')`, [GYM]);
    await sql(`insert into pilot.drill_stop_rules (organization_id, stop_rule_id, drill_id, ordinal, condition_text, scope, rule_kind)
      values ($1, 'stop-new', 'lib-new', 1, 'Stop when the guard drops.', 'universal', 'safety')`, [GYM]);
    await addWorkout('new', 'B');
    await addWorkout('new', 'A');
    for (const [template, adopted, notes] of [['wt-jab-A', 0, true], ['wt-new-B', 1, true], ['wt-new-A', 0, false]] as const) {
      const { status, body } = await send('workouts', 'coach', '', { template_id: template, athlete_id: await addAthlete() });
      expect([template, status, body.error, (body.created as Row | undefined)?.adopted_drills, 'app_notes' in body]).toEqual([template, 201, undefined, adopted, notes]);
    }
  });

  test('at a level the drill does not have is issued as today', async () => {
    const athlete = await addAthlete();
    await restrict(athlete);
    expect(await codeOf(workout(athlete, 'wt-two-C'))).toBeNull();
  });
});

test('a card takes the drill\'s own level or the step\'s, never both', async () => {
  const athlete = await addAthlete();
  const both = { organizationId: GYM, athleteId: athlete, assignedByAccountId: COACH, drillId: 'gym-jab', demandLevel: 'B', stepLevel: 'C' } as const;
  await expect(cards.issueCoachCard(both)).rejects.toThrow('one level, not two');
  expect(await workOf(athlete)).toEqual([]);
});

test('logging: a restriction that comes after the work was given out refuses what spars at its level, and logs the rest', async () => {
  const athlete = await addAthlete();
  const work: Array<[string, unknown, boolean]> = [
    ['single, at C', (await onCard(athlete, { level: 'C' })).assignment_id, true], ['single, at B', (await onCard(athlete, { level: 'B' })).assignment_id, false],
    ['single, no level', (await onCard(athlete)).assignment_id, false], ['a sparring drill at A', (await onCard(athlete, { drill: 'gym-spar', level: 'A' })).assignment_id, true],
    ['step at C', await stepOf(workout(athlete, 'wt-jab-C')), true], ['step at B', await stepOf(workout(athlete, 'wt-jab-B')), false]];
  for (const [name, assignment] of work) expect([name, await codeOf(log(athlete, assignment))]).toEqual([name, null]);
  await restrict(athlete);
  for (const [name, assignment, refused] of work) expect([name, await codeOf(log(athlete, assignment))]).toEqual([name, refused ? RESTRICTED : null]);
});

describe('opened work', () => {
  const rules = async (person: Person, assignment: unknown) => {
    const { status, body } = await send('instruction', person, `?assignment_id=${String(assignment)}`);
    if (status !== 200) throw new Error(JSON.stringify(body));
    const drill = body.drill as Row;
    return { status, keys: [Object.keys(body).sort(), Object.keys(drill).sort()], said: (drill.universal_stop_rules as Row[]).map((rule) => rule.condition_text ?? rule.text) };
  };
  const LIGHT = ['Every drill.', 'Light work.', 'Light work and sparring.'];

  test.each(['athlete', 'parent', 'coach'] as const)('the %s sees the gym\'s rules for the drill and for the level, each once, and nothing else is new', async (person) => {
    const plain = (await onCard(ATHLETE)).assignment_id;
    const asToday = await rules(person, plain);
    expect(asToday).toEqual(expect.objectContaining({ status: 200, said: LIGHT }));
    for (const [assignment, more] of [
      [(await onCard(ATHLETE, { level: 'C' })).assignment_id, ['Sparring.']], [(await onCard(ATHLETE, { level: 'B' })).assignment_id, []],
      [(await onCard(ATHLETE, { level: 'A' })).assignment_id, ['No contact.']], [(await onGap(ATHLETE, { level: 'C' })).assignment_id, ['Sparring.']],
      [await stepOf(workout(ATHLETE, 'wt-jab-C')), ['Sparring.']], [await stepOf(workout(ATHLETE, 'wt-jab-B')), []], [await stepOf(workout(ATHLETE, 'wt-jab-none')), []],
    ] as Array<[string, string[]]>) expect(await rules(person, assignment)).toEqual({ ...asToday, said: [...LIGHT, ...more] });
  });

  test.each(['athlete', 'parent', 'coach'] as const)('finished work too, for the %s', async (person) => {
    const done = (await onCard(ATHLETE, { level: 'C' })).assignment_id;
    await sql(`update pilot.drill_assignments set status = 'completed' where assignment_id = $1`, [done]);
    expect((await rules(person, done)).said).toEqual([...LIGHT, 'Sparring.']);
  });
});

test('the exposure totals count a single drill at its level\'s contact, a step at its own, and the rest at the drill\'s', async () => {
  const athlete = await addAthlete();
  for (const assignment of [(await onCard(athlete, { level: 'C' })).assignment_id, (await onCard(athlete, { level: 'A' })).assignment_id, (await onCard(athlete)).assignment_id,
    await stepOf(workout(athlete, 'wt-jab-C'))]) await log(athlete, assignment);
  const window = { from: '2000-01-01', to: '2999-01-01' } as Parameters<typeof exposure.getAthleteDrillExposure>[0]['window'];
  const totals = await exposure.getAthleteDrillExposure({ organizationId: GYM, athleteId: athlete, window });
  const byContact = Object.fromEntries((totals.drillSessions.byContactLevel as unknown as Row[]).map((bucket) => [bucket.key, bucket.sessions]));
  // The step says none of its own, and that is what it is counted at today.
  expect(byContact).toEqual({ controlled_sparring: 1, none: 2, light_technical: 1 });
});

describe('a whole workout on the caller\'s transaction', () => {
  const issuesOf = (athlete: string) => sql('select issue_id from pilot.workout_issues where athlete_id = $1', [athlete]);

  test('is kept or gone with it, and a repeat of its request is answered there too', async () => {
    const athlete = await addAthlete();
    const key = randomUUID();
    expect(await inTransaction(false, (client) => workout(athlete, 'wt-jab-B', client, key))).toEqual(expect.objectContaining({ outcome: 'issued' }));
    expect([await issuesOf(athlete), await workOf(athlete)]).toEqual([[], []]);
    const [first, repeat] = await inTransaction(true, async (client) => [await workout(athlete, 'wt-jab-B', client, key), await workout(athlete, 'wt-jab-B', client, key)]);
    const [issue] = await issuesOf(athlete);
    expect([first, repeat]).toEqual([expect.objectContaining({ outcome: 'issued', issue_id: issue.issue_id }), expect.objectContaining({ outcome: 'already_issued', issue_id: issue.issue_id })]);
    expect(await workOf(athlete)).toHaveLength(1);
  });

  test('with its steps\' levels told too', async () => {
    const athlete = await addAthlete();
    const ask = { organizationId: GYM, templateId: 'wt-jab-B', athleteId: athlete, actorAccountId: COACH, actorRole: 'coach' as const };
    const { result, stepLevels } = await inTransaction(false, (client) => templates.issueWorkoutTemplateWithLevels(ask, client));
    expect([result.outcome, [...(stepLevels ?? new Map()).values()]]).toEqual(['issued', ['none']]);
    expect([await issuesOf(athlete), await workOf(athlete)]).toEqual([[], []]);
  });

  test('a write that lost a race is refused there, and its next try is answered as the repeat it is', async () => {
    const athlete = await addAthlete();
    const key = randomUUID();
    let other: Promise<unknown> = Promise.resolve();
    const [held, error] = await inTransaction(false, async (client) => {
      await client.query(`set local lock_timeout = '20s'`);
      // The same request, already written by another transaction that has not ended yet.
      const waited = await pilotDb.withTransaction(async (first) => {
        await workout(athlete, 'wt-jab-B', first, key);
        other = workout(athlete, 'wt-jab-B', client, key).then(() => null, (error: unknown) => error);
        for (let i = 0; i < 200; i += 1) {
          if ((await sql(`select 1 from pg_stat_activity where datname = $1 and wait_event_type = 'Lock'`, [DB_NAME])).length > 0) return true;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        return false;
      });
      return [waited, await other];
    });
    // The race itself, not a read on the transaction it ended.
    expect([held, (error as Error | null)?.name]).toEqual([true, 'WorkoutIssueRequestKeyTakenError']);
    expect(await workout(athlete, 'wt-jab-B', undefined, key)).toEqual(expect.objectContaining({ outcome: 'already_issued' }));
    expect(await issuesOf(athlete)).toHaveLength(1);
  });
});

test('with every other connection of the pool in use, work on the caller\'s transaction does not wait for one', async () => {
  const athlete = await addAthlete();
  await pilotDb.withTransaction(async (client) => {
    let free: () => void = () => {};
    const until = new Promise<void>((resolve) => { free = resolve; });
    const taken: Array<Promise<unknown>> = [];
    await new Promise<void>((resolve) => {
      let holding = 0;
      for (let i = 0; i < 9; i += 1) taken.push(pilotDb.withTransaction(async () => { holding += 1; if (holding === 9) resolve(); await until; }));
    });
    let timer: NodeJS.Timeout | undefined;
    const waited = new Promise((resolve) => { timer = setTimeout(() => resolve('waited'), 8_000); });
    const work = (async () => {
      const gap = `gap-${randomUUID()}`;
      await client.query(`insert into pilot.progression_gaps (gap_id, organization_id, athlete_id, coach_account_id, gap_type, gap_description, detected_from)
        values ($1, $2, $3, $4, 'technique', 'Made-up gap', 'coach_observation')`, [gap, GYM, athlete, COACH]);
      await progression.assignDrill({ organizationId: GYM, gapId: gap, athleteId: athlete, assignedByAccountId: COACH, drillId: 'gym-jab', demandLevel: 'C' }, client);
      await onCard(athlete, { level: 'C', client });
      await codeOf(onCard(athlete, { drill: 'gym-two', level: 'C', client }));
      await codeOf(progression.assignDrill({ organizationId: GYM, gapId: gap, athleteId: athlete, assignedByAccountId: COACH, drillId: 'gym-two', demandLevel: 'C' }, client));
      await workout(athlete, 'wt-jab-C', client, randomUUID());
      return 'done';
    })();
    const first = await Promise.race([work, waited]);
    clearTimeout(timer);
    free();
    await Promise.all([...taken, work]);
    expect(first).toBe('done');
  });
  expect(await workOf(athlete)).toHaveLength(3);
});

test('today\'s own routes pass no level: one that is sent is not stored, and not answered', async () => {
  const sent = { demand_level: 'C', demandLevel: 'C', level: 'C', scale_level: 'C', stepLevel: 'C' };
  // Restricted, so a level C that was only looked at would be refused.
  const athlete = await addAthlete();
  await restrict(athlete);
  for (const [route, body] of [['assignments', { gap_id: await addGap(athlete), athlete_id: athlete, drill_id: 'gym-jab' }], ['cards', { athlete_id: athlete, drill_id: 'gym-jab' }],
    ['workouts', { athlete_id: athlete, template_id: 'wt-jab-B' }]] as const) {
    const answer = await send(route, 'coach', '', { ...body, ...sent });
    expect([route, answer.status, answer.body.demand_level ?? null]).toEqual([route, 201, null]);
  }
  expect((await workOf(athlete)).map((row) => row.demand_level)).toEqual([null, null, null]);
});
