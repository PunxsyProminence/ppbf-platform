// Real PostgreSQL-backed test for the closed workout card's lines (lane RH-1,
// drillClosedCard.ts), in the schema production runs.
//
// WHAT IS PROVEN, ON REAL ROWS:
//   * THE SAME VERSION THE INSTRUCTION OPENS. The assignment pins an
//     operational version, which pins a reference version; a newer, active,
//     readable version sits beside it, so following a lineage would show as
//     the wrong words. And for every open assignment, the card has an entry
//     exactly when the athlete's instruction read opens something, with the
//     same rules, contact level and sign-off (parity with
//     resolveAssignmentDrillInstruction).
//   * OPEN WORK ON A RETIRED DRILL keeps its card; finished work on the same
//     drill is not read at all; a withdrawn reference, a gym-written drill and
//     a legacy row have no entry, and nothing says why.
//   * ANOTHER GYM'S DRILL NEVER. Both gyms hold the same ids.
//   * WHICH LIST A RULE GOES TO (Overwatch Q1): the re-warm line (readiness,
//     stored scope universal) goes to the top once; the drill_specific
//     readiness rule stays on its card; the gym's rules are their own list,
//     read even when no step opens anything.
//   * CLAIM TAGS never reach the athlete. ONE STATEMENT for the whole list.
//
// './db' is mocked to route into the embedded server, so the module runs its
// production SQL. Spins up the same disposable, local-only embedded Postgres
// the other migration suites use. It NEVER connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

let activeClient: Client | null = null;
let statements = 0;

jest.mock('./db', () => ({
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    statements += 1;
    return (await activeClient.query(text, params)).rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    statements += 1;
    return (await activeClient.query(text, params)).rows[0] ?? null;
  }),
}));

import { resolveAssignmentDrillInstruction } from './assignmentDrillInstruction';
import { readClosedCards, readTemplateClosedCards, type ClosedCardWork } from './drillClosedCard';
import { getDrillWithDetail } from './drillLibraryV3';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-drill-closed-card-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const DATABASE_NAME = 'ppbf_test_rh1_closed_card';

const ORG_A = 'org-rh1-a';
const ORG_B = 'org-rh1-b';

const REF_LIVE = 'drl-rh1-live';
const REF_V1 = 'drl-rh1-jab-v1';
const REF_V2 = 'drl-rh1-jab-v2';
const REF_RETIRED = 'drl-rh1-retired';
const REF_WITHDRAWN = 'drl-rh1-withdrawn';
const REF_BARE = 'drl-rh1-bare';

const OP_GYM = 'op-rh1-gym';
const OP_LIVE = 'op-rh1-live';
const OP_V1 = 'op-rh1-jab-v1';
const OP_V2 = 'op-rh1-jab-v2';
const OP_RETIRED = 'op-rh1-retired';
const OP_WITHDRAWN = 'op-rh1-withdrawn';
const OP_BARE = 'op-rh1-bare';

const ASG_LEGACY = 'asg-rh1-legacy';
const ASG_GYM = 'asg-rh1-gym';
const ASG_LIVE = 'asg-rh1-live';
const ASG_PINNED = 'asg-rh1-pinned';
const ASG_RETIRED_OPEN = 'asg-rh1-retired-open';
const ASG_RETIRED_DONE = 'asg-rh1-retired-done';
const ASG_WITHDRAWN = 'asg-rh1-withdrawn';
const ASG_BARE = 'asg-rh1-bare';
const ASG_ORG_B = 'asg-rh1-org-b';

const REWARM = 'Re-warm before contact or maximal effort if more than ~20 minutes of inactivity has passed since the warm-up.';

const ORG_A_WORK: ClosedCardWork[] = [
  { assignment_id: ASG_LEGACY, status: 'assigned' },
  { assignment_id: ASG_GYM, status: 'assigned' },
  { assignment_id: ASG_LIVE, status: 'in_progress' },
  { assignment_id: ASG_PINNED, status: 'assigned' },
  { assignment_id: ASG_RETIRED_OPEN, status: 'assigned' },
  { assignment_id: ASG_RETIRED_DONE, status: 'completed' },
  { assignment_id: ASG_WITHDRAWN, status: 'assigned' },
  { assignment_id: ASG_BARE, status: 'assigned' },
];

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
let seededClient: Client;

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address && typeof address === 'object') {
        const { port } = address;
        server.close(() => resolve(port));
      } else {
        server.close(() => reject(new Error('Could not determine a free port')));
      }
    });
  });
}

function connectionStringFor(database: string): string {
  return `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}`;
}

/** A reference version whose every text carries `label`, so a wrong version shows as wrong words. */
async function insertReference(
  client: Client,
  opts: { organizationId?: string; drillId: string; label: string; active?: boolean; lineageId?: string; version?: number; supersedes?: string | null; bare?: boolean; contact?: string; authorization?: boolean; rules?: 'all' | 'rewarm_only' | 'own_only' },
): Promise<void> {
  const organizationId = opts.organizationId ?? ORG_A;
  const { drillId, label } = opts;
  await client.query(
    `insert into pilot.drill_library
       (organization_id, drill_id, lineage_id, version, supersedes_drill_id, name, discipline, category,
        difficulty, target_behavior, purpose, standard_setup, execution, what_good_looks_like,
        what_bad_looks_like, common_errors, corrections, transfer, contact_level, equipment_needed,
        requires_coach_authorization, source_ref, grounding_claim_ids, active, created_by_account_id, created_by_role)
     values ($1,$2,$3,$4,$5,$6,'boxing','footwork','intermediate', 'tb', 'purpose', 'setup', 'execution', 'good',
             $7, $8, $9, 'transfer', $10, 'mitts', $11, 'Manual v3 p.12', array['A2-070'], $12, 'acct-rh1-author', 'platform_owner')`,
    [
      organizationId, drillId, opts.lineageId ?? drillId, opts.version ?? 1, opts.supersedes ?? null, `${label} Drill`,
      opts.bare ? '' : `${label} bad [B3-047]`,
      opts.bare ? '' : `${label} errors`,
      opts.bare ? ' ' : `${label} correction [A2-070]`,
      opts.contact ?? 'light_technical', opts.authorization ?? false, opts.active ?? true,
    ],
  );
  if (!opts.bare) {
    await client.query(
      `insert into pilot.drill_scale_levels
         (organization_id, scale_id, drill_id, scale_level, is_starting_point, demand_description, constraint_applied, contact_level, coach_watch_point, authoring_state)
       values ($1, $2 || '-a', $2, 'A', false, 'demand A', '', 'none', 'watch A', 'authored'),
              ($1, $2 || '-b', $2, 'B', true, 'demand B', '', 'controlled_sparring', 'watch B', 'authored')`,
      [organizationId, drillId],
    );
  }
  // 'rewarm_only' is the seed's 29-drill case: the re-warm line is its only rule.
  const rules = opts.rules ?? 'all';
  await client.query(
    `insert into pilot.drill_stop_rules (organization_id, stop_rule_id, drill_id, ordinal, condition_text, scope, rule_kind)
     select $1, $2 || '-' || r.ordinal, $2, r.ordinal, r.text, r.scope, r.kind
       from (values (1, $3 || ' stop when the guard drops [A2-070].', 'drill_specific', 'safety'),
                    (2, $4, 'universal', 'warmup_decay'),
                    (3, $3 || ' stop the set when it stops sharpening.', 'drill_specific', 'warmup_decay')) as r(ordinal, text, scope, kind)
      where ($5 = 'all') or ($5 = 'rewarm_only' and r.ordinal = 2) or ($5 = 'own_only' and r.ordinal <> 2)`,
    [organizationId, drillId, label, REWARM, rules],
  );
}

async function insertOperational(
  client: Client,
  opts: { organizationId?: string; drillId: string; referenceDrillId?: string | null; active?: boolean },
): Promise<void> {
  await client.query(
    `insert into pilot.drills (organization_id, drill_id, name, category, focus, active, lineage_id, reference_drill_id, version)
     values ($1,$2,$2,'bagwork','Focus.',$3,$2,$4,1)`,
    [opts.organizationId ?? ORG_A, opts.drillId, opts.active ?? true, opts.referenceDrillId ?? null],
  );
}

async function insertAssignment(
  client: Client,
  opts: { organizationId?: string; assignmentId: string; drillId: string | null; status?: string; athleteId?: string; coachId?: string },
): Promise<void> {
  await client.query(
    `insert into pilot.drill_assignments
       (assignment_id, organization_id, gap_id, athlete_id, assigned_by_account_id, drill_id, drill_name, drill_description,
        rep_count, duration_minutes, frequency_per_week, due_date, status, completion_percentage)
     values ($1,$2,null,$3,$4,$5,'typed','Typed on the day.',30,15,3,'2026-10-01',$6,0)`,
    [opts.assignmentId, opts.organizationId ?? ORG_A, opts.athleteId ?? 'ATH-RH1-A', opts.coachId ?? 'acct-rh1-coach-a', opts.drillId, opts.status ?? 'assigned'],
  );
}

async function seededDatabase(): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${DATABASE_NAME}`);
  await admin.query(`create database ${DATABASE_NAME}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(DATABASE_NAME) });
  await client.connect();
  await applyFullSchema(client, { infraDir: INFRA_DIR });

  for (const [organizationId, coachId, athleteId] of [
    [ORG_A, 'acct-rh1-coach-a', 'ATH-RH1-A'],
    [ORG_B, 'acct-rh1-coach-b', 'ATH-RH1-B'],
  ]) {
    await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [organizationId]);
    await client.query(
      `insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model)
       values ($1, 'boxing', 'Boxing', 'striking', 'head_impact')`,
      [organizationId],
    );
    await client.query(
      `insert into pilot.accounts (account_id, login_email, role, organization_id, auth_provider)
       values ($1, $1 || '@ppbf.test', 'coach', $2, 'microsoft')`,
      [coachId, organizationId],
    );
    await client.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Assigned Athlete', '2011-05-06', 'fly', 'active', 'contact', true, $3, now(), now())`,
      [organizationId, athleteId, coachId],
    );
  }

  // The gym's own rules: one for every drill, one narrowed, one readiness line.
  await client.query(
    `insert into pilot.universal_stop_rules (organization_id, universal_rule_id, lineage_id, ordinal, condition_text, rule_kind, applies_to_contact_levels)
     values ($1, 'ust_rh1_a1', 'ust_rh1_a1', 1, 'Stop the drill for any injury [A2-070].', 'safety', null),
            ($1, 'ust_rh1_a2', 'ust_rh1_a2', 2, 'Stop sparring at a standing count.', 'safety', array['controlled_sparring']),
            ($1, 'ust_rh1_a3', 'ust_rh1_a3', 3, $2, 'warmup_decay', null),
            ($1, 'ust_rh1_a4', 'ust_rh1_a4', 4, 'Re-warm before sparring after a long rest.', 'warmup_decay', array['controlled_sparring']),
            ($3, 'ust_rh1_b1', 'ust_rh1_b1', 1, 'Org B rule never shown to A.', 'safety', null)`,
    [ORG_A, REWARM, ORG_B],
  );

  await insertAssignment(client, { assignmentId: ASG_LEGACY, drillId: null });
  await insertOperational(client, { drillId: OP_GYM });
  await insertAssignment(client, { assignmentId: ASG_GYM, drillId: OP_GYM });

  await insertReference(client, { drillId: REF_LIVE, label: 'Live', contact: 'controlled_sparring', authorization: true });
  await insertOperational(client, { drillId: OP_LIVE, referenceDrillId: REF_LIVE });
  await insertAssignment(client, { assignmentId: ASG_LIVE, drillId: OP_LIVE, status: 'in_progress' });

  // v1 pinned; v2 newer, active and adopted beside it.
  await insertReference(client, { drillId: REF_V1, label: 'Jab v1' });
  await client.query(`update pilot.drill_library set superseded_at = now() where organization_id = $1 and drill_id = $2`, [ORG_A, REF_V1]);
  await insertReference(client, { drillId: REF_V2, label: 'Jab v2', lineageId: REF_V1, version: 2, supersedes: REF_V1 });
  await insertOperational(client, { drillId: OP_V1, referenceDrillId: REF_V1 });
  await insertOperational(client, { drillId: OP_V2, referenceDrillId: REF_V2 });
  await insertAssignment(client, { assignmentId: ASG_PINNED, drillId: OP_V1 });

  // Retired by the gym: open work keeps it, finished work does not.
  await insertReference(client, { drillId: REF_RETIRED, label: 'Retired', rules: 'own_only' });
  await insertOperational(client, { drillId: OP_RETIRED, referenceDrillId: REF_RETIRED, active: false });
  await insertAssignment(client, { assignmentId: ASG_RETIRED_OPEN, drillId: OP_RETIRED });
  await insertAssignment(client, { assignmentId: ASG_RETIRED_DONE, drillId: OP_RETIRED, status: 'completed' });

  // The reference itself withdrawn.
  await insertReference(client, { drillId: REF_WITHDRAWN, label: 'Withdrawn', active: false });
  await insertOperational(client, { drillId: OP_WITHDRAWN, referenceDrillId: REF_WITHDRAWN });
  await insertAssignment(client, { assignmentId: ASG_WITHDRAWN, drillId: OP_WITHDRAWN });

  // Nothing written for level 3, no scale levels.
  await insertReference(client, { drillId: REF_BARE, label: 'Bare', bare: true, rules: 'rewarm_only' });
  await insertOperational(client, { drillId: OP_BARE, referenceDrillId: REF_BARE });
  await insertAssignment(client, { assignmentId: ASG_BARE, drillId: OP_BARE });

  // Org B: the same ids, its own words.
  await insertReference(client, { organizationId: ORG_B, drillId: REF_LIVE, label: 'Org B' });
  await insertOperational(client, { organizationId: ORG_B, drillId: OP_LIVE, referenceDrillId: REF_LIVE });
  await insertAssignment(client, { organizationId: ORG_B, assignmentId: ASG_ORG_B, drillId: OP_LIVE, athleteId: 'ATH-RH1-B', coachId: 'acct-rh1-coach-b' });

  // RH-1 PR b: the live drill's version is labelled, its stop rules a draft; Jab v1's has no label row.
  await client.query(
    `insert into pilot.content_record_labels
       (organization_id, target_kind, target_lineage_id, target_version, field_labels, import_id, recorded_by_account_id, recorded_by_role)
     values ($1, 'drill', $2, 1, $3::jsonb, 'imp-rh1', 'acct-rh1-author', 'platform_owner')`,
    [ORG_A, REF_LIVE, JSON.stringify({ stop_rules: { draft: { by: 'model' } }, purpose: { status: 'checked' } })],
  );
  // A label row with evidence only: labelled, every field not checked (getDrillWithDetail's rule).
  await client.query(
    `insert into pilot.content_record_labels
       (organization_id, target_kind, target_lineage_id, target_version, field_labels, evidence, import_id, recorded_by_account_id, recorded_by_role)
     values ($1, 'drill', $2, 1, null, '{}'::jsonb, 'imp-rh1', 'acct-rh1-author', 'platform_owner')`,
    [ORG_A, REF_WITHDRAWN],
  );

  return client;
}

beforeAll(async () => {
  PG_PORT = await findFreePort();
  serverProcess = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderrOutput = '';
  serverProcess.stderr.on('data', (chunk) => {
    stderrOutput += chunk.toString();
  });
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
  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  applyFullSchema = helper.applyFullSchema as typeof applyFullSchema;
  seededClient = await seededDatabase();
  activeClient = seededClient;
});

afterAll(async () => {
  activeClient = null;
  await seededClient?.end().catch(() => {});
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

describe('the closed card reads the drill version the instruction opens (real database)', () => {
  test('one statement for the whole list', async () => {
    statements = 0;
    await readClosedCards(ORG_A, ORG_A_WORK);
    expect(statements).toBe(1);
  });

  test("a live drill: its own rules on the card, the re-warm line at the top, tags stripped, contact and sign-off", async () => {
    const { cards } = await readClosedCards(ORG_A, ORG_A_WORK);
    expect(cards[ASG_LIVE]).toEqual({
      contact_level: 'controlled_sparring',
      requires_coach_authorization: true,
      stop_rules: ['Live stop when the guard drops.', 'Live stop the set when it stops sharpening.'],
      readiness_at_top: true,
      scale_levels: [
        { level: 'A', is_starting_point: false, contact_level: 'none' },
        { level: 'B', is_starting_point: true, contact_level: 'controlled_sparring' },
      ],
      level_three_text: true,
    });
    expect(JSON.stringify(cards)).not.toMatch(/\[[A-Z]\d+-\d+\]/);
    expect(JSON.stringify(cards)).not.toContain(REWARM);
  });

  test('the pinned version is read, never the newer one in its lineage', async () => {
    const { cards } = await readClosedCards(ORG_A, ORG_A_WORK);
    expect(cards[ASG_PINNED].stop_rules[0]).toBe('Jab v1 stop when the guard drops.');
    expect(JSON.stringify(cards)).not.toContain('Jab v2');
  });

  test('open work on a retired drill keeps its card; finished work on the same drill is not read', async () => {
    const { cards } = await readClosedCards(ORG_A, ORG_A_WORK);
    expect(cards[ASG_RETIRED_OPEN].stop_rules[0]).toBe('Retired stop when the guard drops.');
    expect(cards[ASG_RETIRED_DONE]).toBeUndefined();
  });

  test('a withdrawn reference, a gym-written drill and a legacy row have no entry, and nothing says why', async () => {
    const { cards } = await readClosedCards(ORG_A, ORG_A_WORK);
    expect(Object.keys(cards).sort()).toEqual([ASG_BARE, ASG_LIVE, ASG_PINNED, ASG_RETIRED_OPEN].sort());
  });

  test('nothing written for level 3 and no scale levels: level 3 is empty', async () => {
    const { cards } = await readClosedCards(ORG_A, ORG_A_WORK);
    expect(cards[ASG_BARE]).toMatchObject({ level_three_text: false, scale_levels: [] });
  });

  test('a drill whose only rule is the re-warm line: no rules on its card, and the flag says its line is at the top', async () => {
    const { cards, top } = await readClosedCards(ORG_A, ORG_A_WORK);
    expect(cards[ASG_BARE]).toMatchObject({ stop_rules: [], readiness_at_top: true });
    expect(top.before_contact.map((line) => line.text)).toContain(REWARM);
    // A drill with no re-warm line: the flag is false, never guessed from the top.
    expect(cards[ASG_RETIRED_OPEN]).toMatchObject({ readiness_at_top: false });
    expect(cards[ASG_RETIRED_OPEN].stop_rules).toHaveLength(2);
  });

  test("another gym's assignment is never read, and its own ids give its own words", async () => {
    const asA = await readClosedCards(ORG_A, [{ assignment_id: ASG_ORG_B, status: 'assigned' }]);
    expect(asA.cards).toEqual({});
    expect(JSON.stringify(asA)).not.toContain('Org B');
    const asB = await readClosedCards(ORG_B, [{ assignment_id: ASG_ORG_B, status: 'assigned' }, { assignment_id: ASG_LIVE, status: 'assigned' }]);
    expect(Object.keys(asB.cards)).toEqual([ASG_ORG_B]);
    expect(asB.cards[ASG_ORG_B].stop_rules[0]).toBe('Org B stop when the guard drops.');
    expect(asB.top.every_drill).toEqual([{ text: 'Org B rule never shown to A.', contact_levels: null }]);
  });
});

describe("the gym's rules and the re-warm line are their own lists (real database)", () => {
  test('the top: the gym rules in order, a narrowed one with its levels, the re-warm line once', async () => {
    const { top } = await readClosedCards(ORG_A, ORG_A_WORK);
    expect(top).toEqual({
      every_drill: [
        { text: 'Stop the drill for any injury.', contact_levels: null },
        { text: 'Stop sparring at a standing count.', contact_levels: ['controlled_sparring'] },
      ],
      // The re-warm line once, for every drill; the gym's own readiness line keeps its contact levels.
      before_contact: [
        { text: REWARM, contact_levels: null, from_gym: false },
        { text: 'Re-warm before sparring after a long rest.', contact_levels: ['controlled_sparring'], from_gym: true },
      ],
    });
  });

  test('a list with only typed or gym-written work still has the gym rules', async () => {
    const { cards, top } = await readClosedCards(ORG_A, [
      { assignment_id: ASG_LEGACY, status: 'assigned' },
      { assignment_id: ASG_GYM, status: 'assigned' },
    ]);
    expect(cards).toEqual({});
    expect(top.every_drill.map((rule) => rule.text)).toEqual(['Stop the drill for any injury.', 'Stop sparring at a standing count.']);
  });
});

describe('parity with the instruction the athlete opens (real database)', () => {
  test('for every open assignment: an entry exactly when the instruction opens, with its rules, contact and sign-off', async () => {
    const { cards, top } = await readClosedCards(ORG_A, ORG_A_WORK);
    for (const work of ORG_A_WORK.filter((item) => item.status === 'assigned' || item.status === 'in_progress')) {
      const row = await seededClient.query('select drill_id, status from pilot.drill_assignments where organization_id = $1 and assignment_id = $2', [ORG_A, work.assignment_id]);
      const instruction = await resolveAssignmentDrillInstruction(ORG_A, row.rows[0], 'athlete');
      const card = cards[work.assignment_id];
      if (instruction.state !== 'available' || instruction.audience !== 'athlete') {
        expect(card).toBeUndefined();
        continue;
      }
      expect(card).toBeDefined();
      expect(card.contact_level).toBe(instruction.drill.contact_level);
      expect(card.requires_coach_authorization).toBe(Boolean(instruction.drill.requires_coach_authorization));
      const own = instruction.drill.stop_rules.map((rule) => rule.condition_text);
      expect([...card.stop_rules, ...top.before_contact.map((line) => line.text).filter((text) => own.includes(text))].sort()).toEqual([...own].sort());
      expect(card.readiness_at_top).toBe(instruction.drill.stop_rules.some((rule) => rule.rule_kind === 'warmup_decay' && rule.scope === 'universal'));
      expect(card.scale_levels.map((level) => level.level)).toEqual(instruction.drill.scale_levels.map((level) => level.scale_level));
    }
  });
});

// RH-1 PR b: the coach's workout page reads the lines of a template's items by the item's own drill_id, as the
// coach's drill read (getDrillWithDetail) does: no active filter, claim tags kept, this gym only.
describe('the coach template read (real database)', () => {
  const ITEM_DRILLS = [REF_LIVE, REF_V1, REF_WITHDRAWN, REF_V1, 'drl-rh1-missing'];

  test('one statement for the whole template, each drill once', async () => {
    statements = 0;
    const { cards } = await readTemplateClosedCards(ORG_A, ITEM_DRILLS);
    expect(statements).toBe(1);
    expect(Object.keys(cards).sort()).toEqual([REF_LIVE, REF_V1, REF_WITHDRAWN].sort());
  });

  test('the version the item names, a withdrawn one included, with claim tags as stored', async () => {
    const { cards, top } = await readTemplateClosedCards(ORG_A, ITEM_DRILLS);
    expect(cards[REF_V1].stop_rules).toEqual(['Jab v1 stop when the guard drops [A2-070].', 'Jab v1 stop the set when it stops sharpening.']);
    expect(cards[REF_WITHDRAWN].stop_rules[0]).toBe('Withdrawn stop when the guard drops [A2-070].');
    expect(cards[REF_LIVE]).toMatchObject({ contact_level: 'controlled_sparring', requires_coach_authorization: true, readiness_at_top: true });
    expect(top.every_drill.map((rule) => rule.text)).toEqual(['Stop the drill for any injury [A2-070].', 'Stop sparring at a standing count.']);
    expect(top.before_contact[0]).toEqual({ text: REWARM, contact_levels: null, from_gym: false });
  });

  test("the stop rules' AI-draft state as the coach's drill read gives it; no label row, no mark", async () => {
    const { cards } = await readTemplateClosedCards(ORG_A, [REF_LIVE, REF_V1]);
    const live = await getDrillWithDetail(ORG_A, REF_LIVE);
    expect(live?.field_drafts?.labelled).toBe(true);
    expect(cards[REF_LIVE].stop_rules_draft).toBe(live?.field_drafts?.stop_rules);
    expect(cards[REF_LIVE].stop_rules_draft).toBe(true);
    expect(cards[REF_V1]).not.toHaveProperty('stop_rules_draft');
    // A row with no field labels: labelled, the stop rules not checked (null), as the coach's drill read says.
    const withdrawn = await getDrillWithDetail(ORG_A, REF_WITHDRAWN);
    expect(withdrawn?.field_drafts?.labelled).toBe(true);
    const { cards: again } = await readTemplateClosedCards(ORG_A, [REF_WITHDRAWN]);
    expect(again[REF_WITHDRAWN].stop_rules_draft).toBeNull();
    expect(again[REF_WITHDRAWN].stop_rules_draft).toBe(withdrawn?.field_drafts?.stop_rules);
  });

  test("another gym's drill of the same id is never read, nor its rules", async () => {
    const a = await readTemplateClosedCards(ORG_A, [REF_LIVE]);
    const b = await readTemplateClosedCards(ORG_B, [REF_LIVE, REF_V1]);
    expect(a.cards[REF_LIVE].stop_rules[0]).toBe('Live stop when the guard drops [A2-070].');
    expect(b.cards[REF_LIVE].stop_rules[0]).toBe('Org B stop when the guard drops [A2-070].');
    expect(Object.keys(b.cards)).toEqual([REF_LIVE]);
    expect(b.top.every_drill.map((rule) => rule.text)).toEqual(['Org B rule never shown to A.']);
    expect(JSON.stringify(a)).not.toContain('Org B');
  });

  test("parity with the coach's drill read: contact, sign-off and every own rule", async () => {
    const { cards, top } = await readTemplateClosedCards(ORG_A, ITEM_DRILLS);
    for (const drillId of Object.keys(cards)) {
      const drill = await getDrillWithDetail(ORG_A, drillId);
      expect(drill).not.toBeNull();
      if (!drill) continue;
      expect(cards[drillId].contact_level).toBe(drill.contact_level);
      expect(cards[drillId].requires_coach_authorization).toBe(Boolean(drill.requires_coach_authorization));
      const own = drill.stop_rules.map((rule) => rule.condition_text);
      expect([...cards[drillId].stop_rules, ...top.before_contact.map((line) => line.text).filter((text) => own.includes(text))].sort()).toEqual([...own].sort());
    }
  });
});
