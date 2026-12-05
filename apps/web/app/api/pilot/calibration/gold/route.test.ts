// The gold route (PUNCH-1 item 7, PR 7b-2; GO 7412772776 on #2390).
//
// What this pins, with gold.ts mocked (gold.ts itself, the new list read
// included, runs against PostgreSQL in calibrationGold.pg.test.ts):
// - an organization admin only (the legacy 'admin' spelling too); no coach,
//   athlete or platform_owner, and no session at all is a 401;
// - the server mints the gold record id; the caller names an adjudication;
// - promote names ONE record and must say whose body points, or none: it is
//   never defaulted (7-Q1 A);
// - GET passes gold.ts's list through as it is (that list names no account:
//   the pg test pins its select);
// - a second nomination of one adjudication is a 409, not a 500;
// - the audit rows, with shadow_mirror off.

import type { NextRequest } from 'next/server';

import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import {
  listGoldRecordSummaries,
  nominateGoldCandidate,
  promoteGoldRecord,
} from '@/src/server/pilot/calibration/gold';
import { ConflictError } from '@/src/server/pilot/errors';
import { requirePrincipal } from '@/src/server/pilot/http';

import { GOLD_ROLES, GET, POST } from './route';
import { HELD_OUT_ROLES } from '../held-out-boxers/route';

jest.mock('@/src/server/pilot/calibration/gold', () => {
  const actual = jest.requireActual('@/src/server/pilot/calibration/gold');
  return {
    ...actual,
    listGoldRecordSummaries: jest.fn(),
    nominateGoldCandidate: jest.fn(),
    promoteGoldRecord: jest.fn(),
  };
});

jest.mock('@/src/server/pilot/audit', () => ({
  writePilotAuditEvent: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

const mockPrincipal = requirePrincipal as jest.Mock;
const mockList = listGoldRecordSummaries as jest.Mock;
const mockNominate = nominateGoldCandidate as jest.Mock;
const mockPromote = promoteGoldRecord as jest.Mock;
const mockAudit = writePilotAuditEvent as jest.Mock;

const ORG = 'org-1';
const ADMIN = { accountId: 'admin-1', role: 'organization_admin', organizationId: ORG } as unknown as PilotPrincipal;
const LEGACY_ADMIN = { accountId: 'admin-2', role: 'admin', organizationId: ORG } as unknown as PilotPrincipal;

const PROJECT = '11111111-1111-4111-8111-111111111111';
const ADJUDICATION = '22222222-2222-4222-8222-222222222222';
const RECORD = '33333333-3333-4333-8333-333333333333';

const RECORD_ROW = {
  organization_id: ORG,
  gold_record_id: RECORD,
  calibration_project_id: PROJECT,
  calibration_clip_id: 'clip-1',
  video_session_id: 'vid-1',
  ontology_version: 'boxing-ontology-0.5',
  adjudication_id: ADJUDICATION,
  adjudicator_account_id: 'admin-9',
  annotation_set_id_a: 'set-a',
  annotation_set_id_b: 'set-b',
  governance_state: 'candidate',
  eligibility: 'TRAINING_ELIGIBLE',
  promoted_by_account_id: null,
  promoted_at: null,
  notes: null,
  created_at: '2026-12-05T10:00:00.000Z',
};

function get(query = `calibration_project_id=${PROJECT}`): NextRequest {
  return new Request(`http://localhost/api/pilot/calibration/gold?${query}`) as unknown as NextRequest;
}

function post(body: unknown): NextRequest {
  return new Request('http://localhost/api/pilot/calibration/gold', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }) as unknown as NextRequest;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockPrincipal.mockResolvedValue(ADMIN);
});

describe('who', () => {
  test('organization admin only, as the held-out route', () => {
    expect([...GOLD_ROLES]).toEqual(['organization_admin']);
    expect([...HELD_OUT_ROLES]).toEqual([...GOLD_ROLES]);
  });

  test.each(['coach', 'athlete', 'parent', 'platform_owner', 'board', 'staff'])('%s is refused on GET and POST, and nothing is read or written', async (role) => {
    mockPrincipal.mockResolvedValue({ ...ADMIN, role });
    expect((await GET(get())).status).toBe(403);
    expect((await POST(post({ action: 'promote', gold_record_id: RECORD, body_points_from: null }))).status).toBe(403);
    expect((await POST(post({ action: 'nominate', adjudication_id: ADJUDICATION, eligibility: 'LOCKED_TEST' }))).status).toBe(403);
    expect(mockList).not.toHaveBeenCalled();
    expect(mockNominate).not.toHaveBeenCalled();
    expect(mockPromote).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('no session is a 401', async () => {
    mockPrincipal.mockRejectedValue(new Error('Unauthorized'));
    expect((await GET(get())).status).toBe(401);
    expect((await POST(post({ action: 'nominate' }))).status).toBe(401);
  });

  test('the legacy admin spelling is the same role', async () => {
    mockPrincipal.mockResolvedValue(LEGACY_ADMIN);
    mockList.mockResolvedValue([]);
    expect((await GET(get())).status).toBe(200);
  });
});

describe('GET', () => {
  test("lists the study's records, in the gym of the caller, as gold.ts reads them", async () => {
    mockList.mockResolvedValue([{
      gold_record_id: RECORD,
      calibration_clip_id: 'clip-1',
      adjudication_id: ADJUDICATION,
      governance_state: 'gold',
      eligibility: 'LOCKED_TEST',
      resolution_type: 'accept_a',
      body_points_from: 'a',
      promoted_at: '2026-12-05T11:00:00.000Z',
      created_at: '2026-12-05T10:00:00.000Z',
    }]);
    const response = await GET(get());
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    expect(mockList).toHaveBeenCalledWith(ORG, PROJECT);
    const body = await response.json();
    expect(body.records).toHaveLength(1);
    expect(body.records[0].body_points_from).toBe('a');
  });

  test('a missing or malformed study id is a 400 and reads nothing', async () => {
    expect((await GET(get(''))).status).toBe(400);
    expect((await GET(get('calibration_project_id=proj-1'))).status).toBe(400);
    expect(mockList).not.toHaveBeenCalled();
  });
});

describe('POST nominate', () => {
  test('the server mints the id; the caller names only the adjudication and the eligibility', async () => {
    mockNominate.mockResolvedValue(RECORD_ROW);
    const response = await POST(post({
      action: 'nominate',
      adjudication_id: ADJUDICATION,
      eligibility: 'TRAINING_ELIGIBLE',
      gold_record_id: '44444444-4444-4444-8444-444444444444',
      notes: '  keep  ',
    }));
    expect(response.status).toBe(200);
    const input = mockNominate.mock.calls[0][0];
    expect(input.organizationId).toBe(ORG);
    expect(input.adjudicationId).toBe(ADJUDICATION);
    expect(input.eligibility).toBe('TRAINING_ELIGIBLE');
    expect(input.notes).toBe('keep');
    expect(input.goldRecordId).not.toBe('44444444-4444-4444-8444-444444444444');
    expect(input.goldRecordId).toMatch(/^[0-9a-f-]{36}$/);
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
      event_type: 'create',
      entity_type: 'calibration_gold_record',
      entity_id: RECORD,
      details: { eligibility: 'TRAINING_ELIGIBLE' },
      shadow_mirror: false,
      actor_account_id: 'admin-1',
    }));
  });

  test('an eligibility outside the list or a bad adjudication id is a 400, with nothing written', async () => {
    expect((await POST(post({ action: 'nominate', adjudication_id: ADJUDICATION, eligibility: 'ANYTHING' }))).status).toBe(400);
    expect((await POST(post({ action: 'nominate', adjudication_id: 'adj-1', eligibility: 'LOCKED_TEST' }))).status).toBe(400);
    expect((await POST(post({ action: 'nominate', eligibility: 'LOCKED_TEST' }))).status).toBe(400);
    expect(mockNominate).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test("gold.ts's refusal (a held-out boxer's take) reaches the caller, and no audit row is written", async () => {
    mockNominate.mockRejectedValue(new Error('Missing eligibility: a take that names a held-out boxer takes LOCKED_TEST only'));
    const response = await POST(post({ action: 'nominate', adjudication_id: ADJUDICATION, eligibility: 'TRAINING_ELIGIBLE' }));
    expect(response.status).toBe(400);
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('a second nomination of one adjudication (a double tap) is a 409 with no audit row', async () => {
    mockNominate.mockRejectedValue(new ConflictError('This adjudication already has a gold record', 'CALIBRATION_GOLD_ALREADY_NOMINATED'));
    const response = await POST(post({ action: 'nominate', adjudication_id: ADJUDICATION, eligibility: 'LOCKED_TEST' }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: 'This adjudication already has a gold record' });
    expect(mockAudit).not.toHaveBeenCalled();
  });
});

describe('POST promote', () => {
  test.each([['a'], ['b'], [null]])('promotes ONE record, by the caller, with body points from %p', async (side) => {
    mockPromote.mockResolvedValue({ ...RECORD_ROW, governance_state: 'gold', heldOutTightened: false });
    const response = await POST(post({ action: 'promote', gold_record_id: RECORD, body_points_from: side }));
    expect(response.status).toBe(200);
    expect(mockPromote).toHaveBeenCalledTimes(1);
    expect(mockPromote).toHaveBeenCalledWith({
      organizationId: ORG,
      goldRecordId: RECORD,
      promotedByAccountId: 'admin-1',
      bodyPointsFrom: side,
    });
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
      event_type: 'update',
      entity_type: 'calibration_gold_record',
      entity_id: RECORD,
      details: { action: 'promote', eligibility: 'TRAINING_ELIGIBLE', held_out_tightened: false, body_points_from: side },
      shadow_mirror: false,
    }));
  });

  test('a tightening at promotion is reported and audited', async () => {
    mockPromote.mockResolvedValue({ ...RECORD_ROW, governance_state: 'gold', eligibility: 'LOCKED_TEST', heldOutTightened: true });
    const response = await POST(post({ action: 'promote', gold_record_id: RECORD, body_points_from: null }));
    const body = await response.json();
    expect(body.held_out_tightened).toBe(true);
    expect(body.eligibility).toBe('LOCKED_TEST');
    expect(mockAudit.mock.calls[0][0].details.held_out_tightened).toBe(true);
  });

  test('whose body points must be said: missing, or anything but a, b or null, is a 400', async () => {
    for (const body of [
      { action: 'promote', gold_record_id: RECORD },
      { action: 'promote', gold_record_id: RECORD, body_points_from: 'both' },
      { action: 'promote', gold_record_id: RECORD, body_points_from: 'A' },
      { action: 'promote', gold_record_id: RECORD, body_points_from: '' },
    ]) {
      expect((await POST(post(body))).status).toBe(400);
    }
    expect(mockPromote).not.toHaveBeenCalled();
  });

  test('one record only: a list or a bad id is a 400', async () => {
    expect((await POST(post({ action: 'promote', gold_record_id: [RECORD], body_points_from: null }))).status).toBe(400);
    expect((await POST(post({ action: 'promote', gold_record_ids: [RECORD], body_points_from: null }))).status).toBe(400);
    expect((await POST(post({ action: 'promote', gold_record_id: 'gold-1', body_points_from: null }))).status).toBe(400);
    expect(mockPromote).not.toHaveBeenCalled();
  });

  test("the adults-only refusal (7-Q4 A) reaches the caller in its own words, with no audit row", async () => {
    const { ValidationError } = jest.requireActual('@/src/server/pilot/errors');
    mockPromote.mockRejectedValue(new ValidationError('not confirmed adults-only', 'CALIBRATION_GOLD_BODY_READING_NOT_ADULTS_ONLY'));
    const response = await POST(post({ action: 'promote', gold_record_id: RECORD, body_points_from: 'a' }));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe('not confirmed adults-only');
    expect(mockAudit).not.toHaveBeenCalled();
  });
});

test('there is no other action, and no PUT or DELETE', async () => {
  // Each carries everything a promotion needs, so only the action itself can refuse it.
  for (const action of ['exclude', 'tighten', 'Promote', undefined]) {
    expect((await POST(post({ action, gold_record_id: RECORD, body_points_from: 'a' }))).status).toBe(400);
  }
  expect((await POST(post(null))).status).toBe(400);
  expect(mockPromote).not.toHaveBeenCalled();
  expect(mockNominate).not.toHaveBeenCalled();
  expect(mockAudit).not.toHaveBeenCalled();
  const route = await import('./route');
  expect(Object.keys(route).filter((key) => /^[A-Z]+$/.test(key)).sort()).toEqual(['GET', 'POST']);
});
