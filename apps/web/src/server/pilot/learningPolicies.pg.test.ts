// Real PostgreSQL proof of the bars writer (lane L49, learningPolicies.ts): a
// gym admin's ratification is version 1, the next supersedes it, each kind has
// its own chain and one bar in force, and another gym's admin cannot sign this
// gym's bar. It ratifies the approved v1 pattern and calibration bars
// (learningPolicyApprovedV1.ts), the way a gym admin will; the lesson bar is
// taken only as the approved v2 set (OD-2026-12-27-006), and what is stored
// converts; the v1 lesson bar alone is refused with no row written. The gap-outcome verdict bar (OD-2026-12-23-001)
// is ratified through the real route: exact bar and sources only, the
// organization admin of the session's gym only, and read back as its reader
// (gapOutcome.ts) takes it.
//
// Spins up the disposable local-only embedded Postgres the other suites use.
// It NEVER connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { NextRequest } from 'next/server';
import { Client } from 'pg';

import type { PilotPrincipal } from './auth';
import { closePool } from './db';
import { assessGapOutcome } from './gapOutcome';
import {
  APPROVED_GAP_OUTCOME_VERDICT_V2,
  APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS,
} from './gapOutcomeVerdictApprovedV2';
import { convertGapOutcomeVerdictBar } from './gapOutcomeVerdictPolicy';
import { requirePrincipal } from './http';
import {
  APPROVED_ATHLETE_LESSON_V1,
  APPROVED_CITATIONS_V1,
  APPROVED_OBSERVER_CALIBRATION_V1,
  APPROVED_PATTERN_FORMATION_V1,
} from './learningPolicyApprovedV1';
import { APPROVED_LESSON_POLICY_V2, APPROVED_LESSON_POLICY_V2_CITATIONS } from './lessonPolicyApprovedV2';
import { convertLessonBar } from './lessonPolicyConverter';
import { standingBars } from './patterns/fromStore';

// The session is mocked, and only the session: the route, the save and the
// database are real (the gap-outcome kind is ratified through the route below).
jest.mock('./http', () => {
  const actual = jest.requireActual('./http');
  const requirePrincipal = jest.fn();
  const requireMicrosoftAuthenticatedPrincipal = jest.fn(async (request: unknown) => {
    const principal = await requirePrincipal(request);
    if (principal.authProvider !== 'microsoft' || principal.signInMethod !== 'microsoft') {
      throw new Error('Forbidden: Microsoft-authenticated session required');
    }
    return principal;
  });
  return { ...actual, requirePrincipal, requireMicrosoftAuthenticatedPrincipal };
});

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-learning-policies-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const TEST_DB_NAME = 'ppbf_test_learning_policies';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG = 'org-lp-1';
const OTHER_ORG = 'org-lp-2';
const OFFICE = 'acct-lp-office';
const COACH = 'acct-lp-coach';
const OTHER_OFFICE = 'acct-lp-other-office';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;
let writer: typeof import('./learningPolicies');
let route: typeof import('../../../app/api/pilot/admin/learning-policies/route');

function connectionStringFor(database: string): string {
  return `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}`;
}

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

beforeAll(async () => {
  PG_PORT = await freePort();
  serverProcess = spawn(
    process.execPath,
    [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  ) as ChildProcessByStdio<null, Readable, Readable>;
  let stderrOutput = '';
  serverProcess.stderr.on('data', (chunk) => {
    stderrOutput += String(chunk);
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

  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${TEST_DB_NAME}`);
  await admin.query(`create database ${TEST_DB_NAME}`);
  await admin.end();

  db = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await db.connect();
  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  await (helper.applyFullSchema as (client: Client, opts?: { infraDir?: string }) => Promise<unknown>)(db, {
    infraDir: INFRA_DIR,
  });

  await db.query(
    `insert into pilot.organizations (organization_id, organization_name, status)
     values ($1, 'Punxsy Prominence', 'active'), ($2, 'Other Gym', 'active')`,
    [ORG, OTHER_ORG],
  );
  for (const [accountId, role, organizationId] of [
    [OFFICE, 'organization_admin', ORG], [COACH, 'coach', ORG], [OTHER_OFFICE, 'organization_admin', OTHER_ORG],
  ]) {
    await db.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`,
      [accountId, role, organizationId],
    );
    await db.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)`,
      [accountId, organizationId, role],
    );
  }
  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(TEST_DB_NAME);
  // db.ts only honors this when NODE_ENV is exactly 'test' (Jest sets it).
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  writer = await import('./learningPolicies');
  route = await import('../../../app/api/pilot/admin/learning-policies/route');
});

afterAll(async () => {
  await closePool().catch(() => {});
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
});

describe('ratifying a bar', () => {
  const ratify = (overrides: Partial<Parameters<typeof writer.ratifyLearningPolicy>[0]> = {}) => writer.ratifyLearningPolicy({
    organizationId: ORG, kind: 'pattern_formation', parameters: APPROVED_PATTERN_FORMATION_V1,
    citations: APPROVED_CITATIONS_V1.pattern_formation,
    ratifiedByAccountId: OFFICE, ratifiedByRole: 'organization_admin', ...overrides,
  });

  test('the first is version 1; the next supersedes it; each kind keeps its own chain; the v1 lesson bar is refused', async () => {
    const v1 = await ratify();
    expect(v1).toEqual(expect.objectContaining({
      version: 1, status: 'active', supersedes_policy_id: null,
      parameters: APPROVED_PATTERN_FORMATION_V1, citations: APPROVED_CITATIONS_V1.pattern_formation,
    }));
    // Re-ratifying the approved bar is the only new version the save allows (OD-2026-10-18-003).
    const v2 = await ratify();
    expect(v2).toEqual(expect.objectContaining({ version: 2, status: 'active', supersedes_policy_id: v1.policy_id }));
    // SIA-07: the v1 lesson bar alone converts to nothing, so it is refused before any write.
    await expect(ratify({
      kind: 'athlete_lesson', parameters: APPROVED_ATHLETE_LESSON_V1, citations: APPROVED_CITATIONS_V1.athlete_lesson,
    })).rejects.toMatchObject({ status: 400, message: expect.stringContaining('Only the approved v2 lesson bar') });
    const calibration = await ratify({
      kind: 'observer_calibration', parameters: APPROVED_OBSERVER_CALIBRATION_V1,
      citations: APPROVED_CITATIONS_V1.observer_calibration,
    });
    expect(calibration).toEqual(expect.objectContaining({ version: 1, supersedes_policy_id: null }));

    const all = await writer.listLearningPolicies(ORG);
    expect(all.map((row) => [row.policy_kind, row.version, row.status])).toEqual([
      ['observer_calibration', 1, 'active'],
      ['pattern_formation', 2, 'active'],
      ['pattern_formation', 1, 'superseded'],
    ]);
    expect(await writer.listLearningPolicies(OTHER_ORG)).toEqual([]);
  });

  test("another gym's admin cannot sign this gym's bar; nothing is changed", async () => {
    await expect(ratify({ ratifiedByAccountId: OTHER_OFFICE })).rejects.toThrow('Only an admin of this gym');
    const active = (await writer.listLearningPolicies(ORG)).filter((row) => row.policy_kind === 'pattern_formation' && row.status === 'active');
    expect(active.map((row) => row.version)).toEqual([2]);
  });

  test('a bar with no source, out of shape, or not the approved one never reaches the table', async () => {
    await expect(ratify({ citations: [] })).rejects.toThrow('at least one cited source');
    await expect(ratify({ parameters: { currentWithinDays: 84 } })).rejects.toThrow('missing tiers');
    await expect(ratify({ parameters: { ...APPROVED_PATTERN_FORMATION_V1, currentWithinDays: 90 } }))
      .rejects.toThrow('Only the approved numbers');
    await expect(ratify({ citations: [{ source: 'x' }] })).rejects.toThrow('Only the approved cited sources');
    expect((await writer.listLearningPolicies(ORG)).length).toBe(3);
  });
});

describe('the gap-outcome verdict bar, ratified through the route (OD-2026-12-23-001; D5 of OD-2026-12-20-004)', () => {
  const GAP = 'gap_outcome_verdict';
  const URL_BASE = 'http://localhost/api/pilot/admin/learning-policies';
  const mockRequirePrincipal = requirePrincipal as jest.Mock;
  const as = (over: Partial<PilotPrincipal> = {}) => mockRequirePrincipal.mockResolvedValue({
    accountId: OFFICE, role: 'organization_admin', organizationId: ORG, athleteId: null, sessionToken: 'token',
    authProvider: 'microsoft', signInMethod: 'microsoft', ...over,
  } as PilotPrincipal);
  // As the page sends it: the approved set, through JSON.
  const sent = () => JSON.parse(JSON.stringify({
    kind: GAP, parameters: APPROVED_GAP_OUTCOME_VERDICT_V2, citations: APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS,
  })) as { kind: string; parameters: Record<string, Record<string, unknown>>; citations: Record<string, unknown>[] };
  // An unmodified NextRequest, read by the route's own parser (route.ts parses the body in its own realm).
  const post = async (body: unknown) => {
    const request = new NextRequest(URL_BASE, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const response = await route.POST(request);
    return { status: response.status, body: await response.json() as { ok: boolean; error?: string; policy?: { policy_id: string } } };
  };
  const NOT_THE_SET = 'Only the approved gap-outcome bar and its cited sources can be put in force (OD-2026-12-23-001)';
  const gapRows = async (organizationId: string) => (await writer.listLearningPolicies(organizationId))
    .filter((row) => row.policy_kind === GAP);
  // Rule 7, evaluated 2026-03-20, delivered 2026-03-23; every reading is made up.
  const gapInput = {
    gapId: 'gap-1',
    detectedFrom: 'deterministic_rule:load_up_wellness_down',
    detectionData: { energy_recent_avg: 2 },
    evaluationDay: '2026-03-20',
    deliveredDay: '2026-03-23',
    readings: [
      ...['2026-03-05', '2026-03-07', '2026-03-09', '2026-03-11', '2026-03-13'].map((d, i) => ({ observedAt: d, value: [3, 1, 1, 1, 1][i] })),
      ...['2026-03-24', '2026-03-26', '2026-03-28', '2026-03-30', '2026-04-01'].map((d, i) => ({ observedAt: d, value: [2, 4, 4, 4, 4][i] })),
    ],
  };
  const RULE_7_ENERGY = {
    use: 'gap_outcome', rule: 'load_up_wellness_down', measure: 'energy', better: 'increase',
    scale: { minimum: 1, maximum: 5, wholeNumbers: true }, baselineVariant: 'exclude_trigger', baselinePoints: 5, afterPoints: 5,
  } as const;

  afterEach(() => mockRequirePrincipal.mockReset());

  test('until it is ratified the bar is off: nothing stored, nothing in force, the outcome abstains', async () => {
    expect(await gapRows(ORG)).toEqual([]);
    const inForce = writer.gapOutcomeVerdictInForce(await writer.listActiveLearningPolicies(ORG));
    expect(inForce).toBeNull();
    expect(assessGapOutcome(gapInput, inForce)).toMatchObject({ outcome: 'unassessed', reasons: ['NO_RATIFIED_V2_BAR'] });
  });

  test('a looser, altered-scope or wrong-source bar is refused as a 400 and never reaches the table', async () => {
    as();
    const looser = sent();
    looser.parameters.mannWhitneyNap.minimumNonoverlap = 0.94;
    const trend = sent();
    trend.parameters.mannWhitneyNap.maximumBaselineTrend = 1;
    const soreness = sent();
    soreness.parameters.scope.measure = 'soreness';
    const otherRule = sent();
    otherRule.parameters.scope.rule = 'readiness_falling';
    const lesson = sent();
    lesson.parameters.scope.use = 'behaviour_lesson';
    const fewer = sent();
    fewer.citations = fewer.citations.slice(1);
    const padded = sent();
    padded.citations[0].source = ` ${String(padded.citations[0].source)} `;
    const extra = sent();
    extra.citations[0].url = 'https://example.invalid';
    const v1Sources = { ...sent(), citations: APPROVED_CITATIONS_V1.athlete_lesson };
    const v1Bar = { ...sent(), parameters: APPROVED_ATHLETE_LESSON_V1 };
    const cases: [unknown, string][] = [
      [looser, NOT_THE_SET], [trend, NOT_THE_SET], [soreness, NOT_THE_SET], [otherRule, NOT_THE_SET], [lesson, NOT_THE_SET],
      [v1Bar, NOT_THE_SET], [fewer, NOT_THE_SET], [padded, NOT_THE_SET], [extra, NOT_THE_SET], [v1Sources, NOT_THE_SET],
      [{ ...sent(), citations: [] }, NOT_THE_SET],
      // The gap bar sent under a v1 kind is that kind's wrong shape.
      [{ ...sent(), kind: 'observer_calibration' }, 'parameters must be exactly minimumAgreement'],
    ];
    for (const [body, reason] of cases) {
      const { status, body: answer } = await post(body);
      expect(status).toBe(400);
      expect(answer.error).toContain(reason);
    }
    expect(await gapRows(ORG)).toEqual([]);
  });

  test('the platform owner, a coach and the legacy admin role are refused, and nothing is saved', async () => {
    for (const role of ['platform_owner', 'coach', 'admin'] as const) {
      as({ role, accountId: role === 'coach' ? COACH : OFFICE });
      expect((await post(sent())).status).toBe(403);
    }
    expect(await gapRows(ORG)).toEqual([]);
  });

  test('the organization admin ratifies the exact approved set through an unmodified request: 201, stored as the approved set, for the session\'s gym only; the v1 bars stay as they were', async () => {
    const before = (await writer.listLearningPolicies(ORG)).filter((row) => row.policy_kind !== GAP);
    as();
    const { status, body } = await post({ ...sent(), organizationId: OTHER_ORG, organization_id: OTHER_ORG });
    expect(status).toBe(201);
    const stored = await gapRows(ORG);
    expect(stored).toEqual([expect.objectContaining({
      policy_id: body.policy?.policy_id, version: 1, status: 'active', supersedes_policy_id: null,
      ratified_by_account_id: OFFICE, ratified_by_role: 'organization_admin',
      parameters: APPROVED_GAP_OUTCOME_VERDICT_V2, citations: APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS,
    })]);
    const [{ organization_id: storedIn }] = (await db.query<{ organization_id: string }>(
      `select organization_id from pilot.learning_policies where policy_id = $1`, [body.policy?.policy_id],
    )).rows;
    expect(storedIn).toBe(ORG);
    expect(await gapRows(OTHER_ORG)).toEqual([]);
    expect((await writer.listLearningPolicies(ORG)).filter((row) => row.policy_kind !== GAP)).toEqual(before);
    // The pattern standing reads its own bars, as before; the gap bar is not one of them.
    const bars = standingBars(await writer.listActiveLearningPolicies(ORG));
    expect(bars.bars.pattern?.version).toBe(2);
    expect(bars.notEvaluated).toBeNull();
  });

  test('what is stored is what the reader sees: in force for this gym, judging a Rule 7 energy gap at 0.96 / 0.9', async () => {
    const inForce = writer.gapOutcomeVerdictInForce(await writer.listActiveLearningPolicies(ORG));
    expect(inForce).toEqual(expect.objectContaining({
      policyVersion: APPROVED_GAP_OUTCOME_VERDICT_V2.version, ratifiedByAccountId: OFFICE, ratifiedByRole: 'organization_admin',
      bar: APPROVED_GAP_OUTCOME_VERDICT_V2, citations: APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS,
    }));
    expect(convertGapOutcomeVerdictBar(inForce, RULE_7_ENERGY).state).toBe('converted');
    const result = assessGapOutcome(gapInput, inForce);
    expect(result).toMatchObject({ outcome: 'improvement_supported', reasons: [] });
    expect(result.thresholds).toMatchObject({ minimumNonoverlap: 0.96, maximumBaselineTrend: 0.9, significanceLevel: 0.05 });
    // Another gym has none in force.
    expect(writer.gapOutcomeVerdictInForce(await writer.listActiveLearningPolicies(OTHER_ORG))).toBeNull();
  });

  test('ratifying again supersedes the last; another gym\'s admin ratifies for that gym alone', async () => {
    as();
    expect((await post(sent())).status).toBe(201);
    expect((await gapRows(ORG)).map((row) => [row.version, row.status])).toEqual([[2, 'active'], [1, 'superseded']]);
    as({ accountId: OTHER_OFFICE, organizationId: OTHER_ORG });
    expect((await post({ ...sent(), organizationId: ORG })).status).toBe(201);
    expect((await gapRows(OTHER_ORG)).map((row) => [row.version, row.status])).toEqual([[1, 'active']]);
    expect((await gapRows(ORG)).map((row) => row.version)).toEqual([2, 1]);
  });

  // The deepest v1 path: barFor's shape, assertTiersRise, then isDeepStrictEqual over nested tiers (#3003 review note N2).
  test('a v1 bar sent as the page sends it, through the same route and parser, is ratified: 201, stored as approved', async () => {
    as({ accountId: OTHER_OFFICE, organizationId: OTHER_ORG });
    const body = JSON.parse(JSON.stringify({
      kind: 'pattern_formation', parameters: APPROVED_PATTERN_FORMATION_V1, citations: APPROVED_CITATIONS_V1.pattern_formation,
    })) as unknown;
    const { status, body: answer } = await post(body);
    expect(status).toBe(201);
    const stored = (await writer.listLearningPolicies(OTHER_ORG)).filter((row) => row.policy_kind === 'pattern_formation');
    expect(stored).toEqual([expect.objectContaining({
      policy_id: answer.policy?.policy_id, version: 1, status: 'active',
      ratified_by_account_id: OTHER_OFFICE, ratified_by_role: 'organization_admin',
      parameters: APPROVED_PATTERN_FORMATION_V1,
    })]);
    expect((await writer.listLearningPolicies(ORG)).filter((row) => row.policy_kind === 'pattern_formation').length).toBe(2);
  });

  // SIA-07: only the approved v2 set (OD-2026-12-27-006); the v1 bar alone converts to nothing.
  test('the lesson bar through the route: anything but the approved v2 set is a 400 with no row; the set is stored, and converts', async () => {
    const lessonRows = async (organizationId: string) => (await writer.listLearningPolicies(organizationId))
      .filter((row) => row.policy_kind === 'athlete_lesson');
    const inForce = async () => convertLessonBar(writer.lessonBarInForce(await writer.listActiveLearningPolicies(ORG)));
    const sent = () => JSON.parse(JSON.stringify({
      kind: 'athlete_lesson', parameters: APPROVED_LESSON_POLICY_V2, citations: APPROVED_LESSON_POLICY_V2_CITATIONS,
    }));
    const looser = sent();
    looser.parameters.engineFields.minimumNonoverlap = 0.9;
    as({ accountId: OFFICE, organizationId: ORG });
    for (const body of [
      { ...sent(), parameters: APPROVED_ATHLETE_LESSON_V1, citations: APPROVED_CITATIONS_V1.athlete_lesson },
      { ...sent(), parameters: APPROVED_ATHLETE_LESSON_V1 },
      { ...sent(), citations: APPROVED_CITATIONS_V1.athlete_lesson },
      looser,
    ]) {
      const { status, body: answer } = await post(JSON.parse(JSON.stringify(body)));
      expect(status).toBe(400);
      expect(answer.error).toContain('Only the approved v2 lesson bar');
    }
    expect(await lessonRows(ORG)).toEqual([]);
    // Nothing ratified: the converter abstains.
    expect((await inForce()).state).toBe('refused');

    const { status, body } = await post(sent());
    expect(status).toBe(201);
    expect(await lessonRows(ORG)).toEqual([expect.objectContaining({
      policy_id: body.policy?.policy_id, version: 1, status: 'active',
      parameters: APPROVED_LESSON_POLICY_V2, citations: APPROVED_LESSON_POLICY_V2_CITATIONS,
      ratified_by_account_id: OFFICE, ratified_by_role: 'organization_admin',
    })]);
    expect(await lessonRows(OTHER_ORG)).toEqual([]);
    expect(await inForce()).toMatchObject({
      state: 'converted',
      policies: { behaviourLesson: {
        lessonPolicy: { policyVersion: '1', ratifiedByAccountId: OFFICE, minimumTransferContexts: 1 },
        verdictPolicy: { minimumNonoverlap: 0.96, maximumBaselineTrend: 0.2 },
      } },
    });
  });

  // #3003 review note N1 (comment 8037029096), on the real route and database.
  test('an empty, cut-off or non-JSON body is refused as a 400 through the route, and nothing is written', async () => {
    const total = async () => (await db.query<{ n: number }>(`select count(*)::int as n from pilot.learning_policies`)).rows[0].n;
    const before = await total();
    as();
    for (const raw of ['', '{', 'not json']) {
      const response = await route.POST(new NextRequest(URL_BASE, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: raw,
      }));
      expect(response.status).toBe(400);
    }
    expect(await total()).toBe(before);
  });
});
