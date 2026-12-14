import fs from 'node:fs';
import path from 'node:path';

import { NextRequest } from 'next/server';

import { GET as coachGet, POST as coachPost } from '@/app/api/pilot/coach/athlete-body-mass/route';
import { POST as athletePost } from '@/app/api/pilot/athlete/check-in/body-mass/route';
import { POST as observationPost } from '@/app/api/pilot/shadow/formulas/observations/route';
import {
  BODY_MASS_ABOVE_ZERO_MESSAGE,
  BODY_MASS_AT_OR_BELOW_ZERO_CODE,
  bodyWeightAtOrBelowZero,
  summarizeBodyMass,
} from './athleteBodyMass';
import { writePilotAuditEvent } from './audit';
import type { PilotPrincipal } from './auth';
import { query, queryOne } from './db';
import { autoCalculateForObservationContext } from './formulas/autoCalculation';
import { saveFormulaObservation } from './formulas/repository';
import { recalculateForSupersededObservation } from './formulas/runner';
import { requirePrincipal } from './http';

/**
 * BODYMASS-1 (wave-3 brief; OVERWATCH GO on #2725): body weight entry and
 * correction. OD-2026-10-04-029 governs: the athlete or their coach may
 * correct a mistyped weight, and the original stays on record.
 *
 *   19A-F4  a weight of 0 or below on the sparring path is refused, in the
 *           words "Enter a weight above 0." (Overwatch Q1 A); one already
 *           stored is listed for correction and can be corrected.
 *   19A-F5  a coach can correct an athlete's weight when the only one in the
 *           last month is out of range -- and the list reaches exactly the
 *           readers the weight reaches today, minors included (Overwatch's
 *           check to record).
 *   19A-F7  a correction re-runs the results the old entry fed and the
 *           detection for its context; if that fails the correction stands
 *           and the answer says the results could not be calculated.
 *
 * WHAT IS REAL. The three routes, access.ts and athleteBodyMass.ts. The
 * session, the database (a fake that answers only predicates the SQL
 * carries), the observation store, the audit write and the two calculation
 * steps are faked.
 */

jest.mock('./http', () => {
  const actual = jest.requireActual('./http');
  return { ...actual, requirePrincipal: jest.fn() };
});
jest.mock('./db', () => ({ query: jest.fn(), queryOne: jest.fn(), withTransaction: jest.fn() }));
jest.mock('./formulas/repository', () => {
  const actual = jest.requireActual('./formulas/repository');
  return { ...actual, saveFormulaObservation: jest.fn() };
});
jest.mock('./formulas/runner', () => {
  const actual = jest.requireActual('./formulas/runner');
  return { ...actual, recalculateForSupersededObservation: jest.fn() };
});
jest.mock('./formulas/autoCalculation', () => {
  const actual = jest.requireActual('./formulas/autoCalculation');
  return { ...actual, autoCalculateForObservationContext: jest.fn() };
});
jest.mock('./audit', () => ({ writePilotAuditEvent: jest.fn() }));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockQuery = query as jest.Mock;
const mockQueryOne = queryOne as jest.Mock;
const mockSave = saveFormulaObservation as jest.Mock;
const mockAudit = writePilotAuditEvent as jest.Mock;
const mockRecalculate = recalculateForSupersededObservation as jest.Mock;
const mockAutoCalculate = autoCalculateForObservationContext as jest.Mock;

const NOW = new Date('2026-10-04T18:00:00Z');
const DAY = 24 * 60 * 60 * 1_000;

interface FakeAthlete { organization_id: string; athlete_id: string; coach_id: string; dob: string | null }
interface FakeWeighIn {
  organization_id: string;
  athlete_id: string;
  observation_id: string;
  numeric_value: number;
  unit: string;
  observed_at: string;
  supersedes?: string;
}

let athletes: FakeAthlete[];
let weighIns: FakeWeighIn[];
let statements: string[];
let order: string[];

const normalize = (sql: string) => sql.replace(/\s+/g, ' ').trim();
const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();

function entry(athleteId: string, id: string, kilograms: number, daysAgo: number, organizationId = 'org-1'): FakeWeighIn {
  return {
    organization_id: organizationId,
    athlete_id: athleteId,
    observation_id: id,
    numeric_value: kilograms,
    unit: 'kilograms',
    observed_at: ago(daysAgo),
  };
}

beforeEach(() => {
  jest.useFakeTimers().setSystemTime(NOW);
  athletes = [
    // A youth (14 on NOW) whose only weight this month is a stored 0.
    { organization_id: 'org-1', athlete_id: 'ath-zero', coach_id: 'coach-record', dob: '2012-03-01' },
    // A youth whose only weight this month is a slip, 700 for 70.0.
    { organization_id: 'org-1', athlete_id: 'ath-slip', coach_id: 'coach-record', dob: '2012-03-01' },
    // A youth with an in-range weight: today's readers of a weight.
    { organization_id: 'org-1', athlete_id: 'ath-ok', coach_id: 'coach-record', dob: '2012-03-01' },
    // Another gym's youth with only a 0.
    { organization_id: 'org-2', athlete_id: 'ath-elsewhere', coach_id: 'coach-elsewhere', dob: '2012-03-01' },
  ];
  weighIns = [
    entry('ath-zero', 'zero-1', 0, 2),
    entry('ath-slip', 'slip-1', 700, 2),
    entry('ath-ok', 'ok-1', 70, 2),
    entry('ath-elsewhere', 'else-1', 0, 2, 'org-2'),
  ];
  statements = [];
  order = [];

  mockQueryOne.mockImplementation(async (sql: string, params: unknown[]) => {
    const text = normalize(sql);
    statements.push(text);
    const values = params as string[];
    if (text.includes('from pilot.shadow_formula_observations')) {
      if (!text.includes('organization_id = $1') || !text.includes('athlete_id = $2')) {
        throw new Error(`entry lookup without its scope: ${text}`);
      }
      const [organizationId, athleteId, observationId] = values;
      const hit = weighIns.find((row) => row.organization_id === organizationId
        && row.athlete_id === athleteId && row.observation_id === observationId);
      return hit ? { context_id: `ctx-${hit.observation_id}`, observed_at: hit.observed_at } : null;
    }
    if (text.includes('from pilot.guardian_links') || text.includes('from pilot.coach_coverage')) return null;
    if (text.includes('from pilot.athletes')) {
      if (text.includes('as dob')) {
        const [organizationId, athleteId] = values;
        const hit = athletes.find((row) => row.organization_id === organizationId && row.athlete_id === athleteId);
        return hit ? { dob: hit.dob } : null;
      }
      const organizationPredicate = /organization_id = \$(\d+)/.exec(text);
      const organizationId = organizationPredicate ? values[Number(organizationPredicate[1]) - 1] : null;
      const inOrganization = (row: FakeAthlete) => organizationId === null || row.organization_id === organizationId;
      if (text.includes('coach_id = $2')) {
        const [athleteId, coachId] = values;
        const hit = athletes.find((row) => row.athlete_id === athleteId && row.coach_id === coachId && inOrganization(row));
        return hit ? { athlete_id: hit.athlete_id } : null;
      }
      const [athleteId] = values;
      const hit = athletes.find((row) => row.athlete_id === athleteId && inOrganization(row));
      return hit ? { athlete_id: hit.athlete_id } : null;
    }
    throw new Error(`unexpected SQL in this test: ${text}`);
  });

  mockQuery.mockImplementation(async (sql: string, params: unknown[]) => {
    const text = normalize(sql);
    statements.push(text);
    if (!text.includes('from pilot.shadow_formula_observations') || !text.includes("observation_kind = 'body_weight'")) {
      throw new Error(`unexpected list query: ${text}`);
    }
    const [organizationId, athleteId, from, to] = params as string[];
    return weighIns
      .filter((row) => row.organization_id === organizationId
        && row.athlete_id === athleteId
        && !weighIns.some((other) => other.supersedes === row.observation_id)
        && row.observed_at > from
        && row.observed_at <= to)
      .sort((a, b) => a.observed_at.localeCompare(b.observed_at));
  });

  mockSave.mockImplementation(async (input: {
    organizationId: string; athleteId: string; value: number; unit: string;
    observedAt: string; supersedesObservationId?: string | null;
  }) => {
    order.push('save');
    const saved: FakeWeighIn = {
      organization_id: input.organizationId,
      athlete_id: input.athleteId,
      observation_id: `fix-of-${input.supersedesObservationId}`,
      numeric_value: input.value,
      unit: input.unit,
      observed_at: input.observedAt,
      supersedes: input.supersedesObservationId ?? undefined,
    };
    weighIns.push(saved);
    return { observationId: saved.observation_id, supersedesObservationId: input.supersedesObservationId ?? null };
  });
  mockAudit.mockImplementation(async () => { order.push('audit'); });
  mockRecalculate.mockImplementation(async () => { order.push('recalculate'); return []; });
  mockAutoCalculate.mockImplementation(async () => { order.push('auto_calculate'); return []; });
});

afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
});

function principal(overrides: Partial<PilotPrincipal>): PilotPrincipal {
  return {
    accountId: 'coach-record',
    role: 'coach',
    organizationId: 'org-1',
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'microsoft',
    ...overrides,
  } as PilotPrincipal;
}

async function coachRead(caller: Partial<PilotPrincipal>, athleteId: string) {
  mockRequirePrincipal.mockResolvedValue(principal(caller));
  const response = await coachGet(new NextRequest(
    `http://localhost/api/pilot/coach/athlete-body-mass?athlete_id=${athleteId}`,
  ));
  return { status: response.status, payload: (await response.json()) as Record<string, unknown> };
}

async function coachCorrect(caller: Partial<PilotPrincipal>, athleteId: string, observationId: string, kilograms: number) {
  mockRequirePrincipal.mockResolvedValue(principal(caller));
  const response = await coachPost(new NextRequest('http://localhost/api/pilot/coach/athlete-body-mass', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ athlete_id: athleteId, observation_id: observationId, body_mass: kilograms, body_mass_unit: 'kg' }),
  }));
  return { status: response.status, payload: (await response.json()) as Record<string, unknown> };
}

async function postSparringWeight(value: unknown) {
  mockRequirePrincipal.mockResolvedValue(principal({ role: 'athlete', accountId: 'acct-athlete', athleteId: 'ath-ok' }));
  const response = await observationPost(new NextRequest('http://localhost/api/pilot/shadow/formulas/observations', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      athleteId: 'ath-ok',
      contextId: 'sparring_1',
      kind: 'body_weight',
      value,
      unit: 'kilograms',
      dimensions: {},
      observedAt: NOW.toISOString(),
      idempotencyKey: 'sparring_1-body_weight',
    }),
  }));
  return { status: response.status, payload: (await response.json()) as Record<string, unknown> };
}

describe('19A-F4: a weight of 0 or below on the sparring path', () => {
  test.each([0, -0, -3])('%p is refused, in the agreed words, before anything is read or stored', async (value) => {
    const { status, payload } = await postSparringWeight(value);
    expect(status).toBe(400);
    expect(payload).toEqual({ ok: false, error: 'Enter a weight above 0.', code: BODY_MASS_AT_OR_BELOW_ZERO_CODE });
    expect(mockSave).not.toHaveBeenCalled();
    expect(statements).toEqual([]);
  });

  test('only 0 or below: a slip such as 700 for 70.0, a small number and a blank are not refused by it', () => {
    expect(BODY_MASS_ABOVE_ZERO_MESSAGE).toBe('Enter a weight above 0.');
    for (const value of [0, -0.1, -80]) expect(bodyWeightAtOrBelowZero(value)).toBe(true);
    for (const value of [0.1, 5, 70, 700, null, undefined, Number.NaN, '0']) {
      expect(bodyWeightAtOrBelowZero(value)).toBe(false);
    }
  });

  test('the sparring page checks the same words before sending, and knows the refusal when the server gives it', () => {
    const page = fs.readFileSync(path.join(__dirname, '../../../app/athlete/dashboard/sparring/page.tsx'), 'utf8');
    expect(page).toContain(`const WEIGHT_ABOVE_ZERO = '${BODY_MASS_ABOVE_ZERO_MESSAGE}';`);
    expect(page).toContain(`const WEIGHT_REFUSED_CODE = '${BODY_MASS_AT_OR_BELOW_ZERO_CODE}';`);
    expect(page).toMatch(/if \(bodyWeightKg\.trim\(\) && Number\(bodyWeightKg\) <= 0\) \{\s*setStatusMessage\(WEIGHT_ABOVE_ZERO\);\s*return;/);
  });

  test('a 0 already stored is listed for correction, and still left out of the flag', async () => {
    const summary = await summarizeBodyMass('org-1', 'ath-zero', NOW);
    expect(summary.latest).toBeNull();
    expect(summary.flagged).toBe(false);
    expect(summary.correctable_entries).toEqual([
      { observation_id: 'zero-1', kilograms: 0, pounds: 0, observed_at: ago(2) },
    ]);
  });
});

describe('19A-F5: a coach corrects a weight when no in-range one is in the lookback', () => {
  test.each(['ath-zero', 'ath-slip'])('%s: the coach gets the correction list and can correct', async (athleteId) => {
    const { status, payload } = await coachRead({ accountId: 'coach-record' }, athleteId);
    expect(status).toBe(200);
    expect(payload.can_correct).toBe(true);
    expect(payload.body_mass).toMatchObject({ latest: null, flagged: false, flag_text: null });
    expect((payload.body_mass as { correctable_entries: unknown[] }).correctable_entries).toHaveLength(1);
  });

  test('the stored 0 is corrected; the original stays on record and the corrected weight is shown', async () => {
    const { status, payload } = await coachCorrect({ accountId: 'coach-record' }, 'ath-zero', 'zero-1', 52);
    expect(status).toBe(200);
    expect(payload.corrected).toEqual({
      observation_id: 'fix-of-zero-1',
      supersedes_observation_id: 'zero-1',
      calculation_failed: false,
    });
    expect(weighIns.find((row) => row.observation_id === 'zero-1')).toMatchObject({ numeric_value: 0 });
    expect(payload.body_mass).toMatchObject({ latest: { observation_id: 'fix-of-zero-1', kilograms: 52 } });
  });

  // Overwatch's check to record: the new list goes to the same readers as the
  // weight today, minors included. Each caller's answer for an athlete whose
  // only weight is out of range has the same shape (status, a weight or none,
  // may correct) as for a youth with an in-range weight.
  test.each([
    ['coach of record', { accountId: 'coach-record' }],
    ['same-gym coach with no assignment', { accountId: 'coach-unrelated' }],
    ['organization admin', { accountId: 'acct-admin', role: 'organization_admin' as const }],
    ['legacy admin', { accountId: 'acct-admin', role: 'admin' as const }],
    ['another gym\'s coach', { accountId: 'coach-elsewhere', organizationId: 'org-2' }],
    ['parent', { accountId: 'acct-parent', role: 'parent' as const }],
    ['athlete', { accountId: 'acct-athlete', role: 'athlete' as const, athleteId: 'ath-zero' }],
    ['platform owner', { accountId: 'acct-owner', role: 'platform_owner' as const }],
  ])('%s reaches the out-of-range list exactly as they reach an in-range weight', async (_label, caller) => {
    const shape = async (athleteId: string) => {
      const { status, payload } = await coachRead(caller, athleteId);
      return { status, hasWeight: payload.body_mass != null, canCorrect: payload.can_correct ?? null };
    };
    expect(await shape('ath-zero')).toEqual(await shape('ath-ok'));
    expect(await shape('ath-slip')).toEqual(await shape('ath-ok'));
  });

  test('another gym\'s coach is refused before any weight is read, and cannot correct', async () => {
    const read = await coachRead({ accountId: 'coach-record' }, 'ath-elsewhere');
    expect(read.status).toBe(403);
    expect(statements.some((sql) => sql.includes('shadow_formula_observations'))).toBe(false);

    const corrected = await coachCorrect({ accountId: 'coach-record' }, 'ath-elsewhere', 'else-1', 50);
    expect(corrected.status).toBe(403);
    expect(mockSave).not.toHaveBeenCalled();
  });

  test('the organization admin sees no Correct: can_correct stays false, and a correction is refused', async () => {
    const read = await coachRead({ accountId: 'acct-admin', role: 'organization_admin' }, 'ath-zero');
    expect(read.payload.can_correct).toBe(false);
    const corrected = await coachCorrect({ accountId: 'acct-admin', role: 'organization_admin' }, 'ath-zero', 'zero-1', 50);
    expect(corrected.status).toBe(403);
    expect(mockSave).not.toHaveBeenCalled();
  });
});

describe('19A-F7: a correction calculates its results again', () => {
  test('after the store and the audit row, the results the old entry fed and the context detection run', async () => {
    const { status, payload } = await coachCorrect({ accountId: 'coach-record' }, 'ath-ok', 'ok-1', 71);
    expect(status).toBe(200);
    expect(order).toEqual(['save', 'audit', 'recalculate', 'auto_calculate']);
    expect(mockRecalculate).toHaveBeenCalledWith({
      organizationId: 'org-1',
      athleteId: 'ath-ok',
      supersededObservationId: 'ok-1',
      replacementObservationId: 'fix-of-ok-1',
    });
    expect(mockAutoCalculate).toHaveBeenCalledWith({ organizationId: 'org-1', athleteId: 'ath-ok', contextId: 'ctx-ok-1' });
    expect(payload.corrected).toMatchObject({ calculation_failed: false });
  });

  test.each([
    ['the recalculation', () => mockRecalculate.mockRejectedValueOnce(new Error('db down'))],
    ['the detection', () => mockAutoCalculate.mockRejectedValueOnce(new Error('db down'))],
  ])('when %s fails, the correction stands and the answer says the results were not calculated', async (_label, fail) => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    fail();
    const { status, payload } = await coachCorrect({ accountId: 'coach-record' }, 'ath-ok', 'ok-1', 71);
    expect(status).toBe(200);
    expect(payload.corrected).toEqual({
      observation_id: 'fix-of-ok-1',
      supersedes_observation_id: 'ok-1',
      calculation_failed: true,
    });
    expect(mockAudit).toHaveBeenCalledTimes(1);
    expect(payload.body_mass).toMatchObject({ latest: { kilograms: 71 } });
    // The log names the step and the entry, never a weight.
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/\b71\b|\b70\b/);
    log.mockRestore();
  });

  test('the athlete\'s own correction recalculates too, and says so when it could not', async () => {
    mockRecalculate.mockRejectedValueOnce(new Error('db down'));
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mockRequirePrincipal.mockResolvedValue(principal({ role: 'athlete', accountId: 'acct-athlete', athleteId: 'ath-zero' }));
    const response = await athletePost(new NextRequest('http://localhost/api/pilot/athlete/check-in/body-mass', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ observation_id: 'zero-1', body_mass: 115, body_mass_unit: 'lb' }),
    }));
    const payload = (await response.json()) as Record<string, unknown>;
    expect(response.status).toBe(200);
    expect(payload.corrected).toMatchObject({ supersedes_observation_id: 'zero-1', calculation_failed: true });
    expect(mockAutoCalculate).toHaveBeenCalledWith({ organizationId: 'org-1', athleteId: 'ath-zero', contextId: 'ctx-zero-1' });
    log.mockRestore();
  });
});
