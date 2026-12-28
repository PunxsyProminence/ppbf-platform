// The platform owner never sees or acts on a document filed against an athlete
// (audit F-02 and F-03, ported from PR #2997; App Overwatch option A on #3005,
// applying OD-2026-09-28-005). Gym-wide documents stay reviewable by that role
// (OD-2026-10-02-013 answer 5A), and organization admins keep both.
//
// The route runs against the REAL shadowLibrary helpers with only the database
// module replaced. The queue rule is a SQL predicate, so the fake below applies
// it when the statement carries it AND the caller asked for it: that proves the
// route asks. That the SQL itself works is proved against real PostgreSQL in
// src/server/pilot/platformOwnerAthleteDocuments.pg.test.ts.

jest.mock('@/src/server/pilot/db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
  withTransaction: jest.fn(),
}));
jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});
jest.mock('@/src/server/pilot/shadowEvents', () => ({ emitShadowEvent: jest.fn() }));
jest.mock('@/src/server/pilot/shadowTelemetry', () => ({ writeShadowTelemetryEvent: jest.fn() }));

import { NextRequest } from 'next/server';

import { GET, PATCH } from './route';
import { query, queryOne } from '@/src/server/pilot/db';
import { requirePrincipal } from '@/src/server/pilot/http';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

const mockQuery = jest.mocked(query);
const mockQueryOne = jest.mocked(queryOne);
const mockRequirePrincipal = jest.mocked(requirePrincipal);

// One document filed against an athlete and one gym-wide document, as the
// queue's document select returns them. Made-up values only.
const ATHLETE_DOCUMENT = {
  document_id: 'doc_athlete',
  source_id: 'source_1',
  document_name: 'athlete-filed-document.pdf',
  subject_id: 'ath-1',
  ingest_state: 'indexed',
  index_completed_at: '2026-12-01T00:00:00.000Z',
  approval_state: 'pending_review',
  verification_state: 'unverified',
  extraction_error: null,
  chunk_count: 1,
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-01T00:00:00.000Z',
};
const GYM_DOCUMENT = { ...ATHLETE_DOCUMENT, document_id: 'doc_gym', document_name: 'gym-wide-document.pdf', subject_id: null };

function as(role: PilotPrincipal['role']): void {
  mockRequirePrincipal.mockResolvedValue({
    accountId: 'acct-1',
    role,
    organizationId: 'org-a',
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'microsoft',
  } as PilotPrincipal);
}

function getQueue(): Promise<Response> {
  return GET(new NextRequest('http://localhost/api/pilot/shadow/evidence/review', { method: 'GET' }));
}

function patch(body: Record<string, unknown>): Promise<Response> {
  return PATCH(new NextRequest('http://localhost/api/pilot/shadow/evidence/review', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }));
}

const approveAthleteDocument = {
  entityType: 'document', entityId: 'doc_athlete', action: 'review', approvalState: 'approved',
};

const completeIndexingOfAthleteDocument = { entityType: 'document', entityId: 'doc_athlete', action: 'complete_indexing' };

function documentWrites(): unknown[][] {
  return mockQueryOne.mock.calls.filter(([sql]) => /update\s+pilot\.shadow_library_documents/i.test(String(sql)));
}

beforeEach(() => {
  jest.clearAllMocks();
  // The queue runs two selects: sources, then documents.
  mockQuery.mockImplementation(async (sql: string, params: unknown[] = []) => {
    if (!/from\s+pilot\.shadow_library_documents/i.test(sql)) return [] as never;
    const gymWideOnly = sql.includes('(not $3::boolean or d.subject_id is null)') && params[2] === true;
    return (gymWideOnly ? [GYM_DOCUMENT] : [ATHLETE_DOCUMENT, GYM_DOCUMENT]) as never;
  });
  // Every single-row statement finds the athlete-filed document.
  mockQueryOne.mockResolvedValue({ ...ATHLETE_DOCUMENT, organization_id: 'org-a' } as never);
});

// Positive controls. They pin the path the refusals below walk: the real
// helper, this gym, this document. If one of these breaks, the refusals prove
// nothing.
test('control: an organization admin is sent both documents of the gym shelf queue', async () => {
  as('organization_admin');
  const response = await getQueue();
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.documents.map((row: { document_id: string }) => row.document_id)).toEqual(['doc_athlete', 'doc_gym']);
  expect(mockQuery.mock.calls.every(([, params]) => (params as unknown[])[0] === 'org-a')).toBe(true);
});

test('control: an organization admin may approve the athlete-filed document, written for the session gym', async () => {
  as('organization_admin');
  const response = await patch(approveAthleteDocument);
  expect(response.status).toBe(200);
  expect(documentWrites()).toHaveLength(1);
  expect(documentWrites()[0][1]).toEqual(expect.arrayContaining(['doc_athlete', 'org-a']));
});

test('control: an organization admin may complete indexing of the athlete-filed document', async () => {
  as('organization_admin');
  const response = await patch(completeIndexingOfAthleteDocument);
  expect(response.status).toBe(200);
});

// The platform owner stays an approver of the gym shelf (OD-2026-10-02-013
// answer 5A). These two controls hold that, so the refusals below cannot
// be met by simply taking the role off the route.
test('control: the platform owner is sent the gym shelf queue', async () => {
  as('platform_owner');
  const response = await getQueue();
  expect(response.status).toBe(200);
  expect(await response.text()).toContain('doc_gym');
});

test('control: the platform owner may index and approve a gym-wide document', async () => {
  as('platform_owner');
  mockQueryOne.mockResolvedValue({ ...GYM_DOCUMENT, organization_id: 'org-a' } as never);
  expect((await patch({ ...completeIndexingOfAthleteDocument, entityId: 'doc_gym' })).status).toBe(200);
  expect((await patch({ ...approveAthleteDocument, entityId: 'doc_gym' })).status).toBe(200);
  expect(documentWrites()).toHaveLength(2);
});

test('F-02: the platform owner is not sent a document filed against an athlete (name or athlete id)', async () => {
  as('platform_owner');
  const response = await getQueue();
  // Still answered, still holding the gym-wide document: an error answer is
  // not the fix.
  expect(response.status).toBe(200);
  const text = await response.text();
  expect(text).toContain('doc_gym');
  expect(text).not.toContain('ath-1');
  expect(text).not.toContain('athlete-filed-document.pdf');
});

// The route's own 404, and nothing written.
async function expectNotFoundWithoutWrite(response: Response): Promise<void> {
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: 'Not found' });
  expect(documentWrites()).toHaveLength(0);
}

describe.each([
  ['approve', approveAthleteDocument],
  ['reject', { ...approveAthleteDocument, approvalState: 'rejected' }],
  ['return to pending', { ...approveAthleteDocument, approvalState: 'pending_review' }],
  ['complete indexing of', completeIndexingOfAthleteDocument],
])('F-03: the platform owner, asking to %s a document', (_label, body) => {
  test('gets the 404 when it is filed against an athlete, after one lookup by gym and document id', async () => {
    as('platform_owner');
    await expectNotFoundWithoutWrite(await patch(body));
    expect(mockQueryOne).toHaveBeenCalledTimes(1);
    expect(mockQueryOne.mock.calls[0][1]).toEqual(['org-a', 'doc_athlete']);
  });

  test('gets the same 404 when there is no such document', async () => {
    as('platform_owner');
    mockQueryOne.mockResolvedValue(null as never);
    await expectNotFoundWithoutWrite(await patch(body));
  });

  test('writes nothing when the lookup itself fails', async () => {
    as('platform_owner');
    mockQueryOne.mockRejectedValue(new Error('connection lost'));
    expect((await patch(body)).status).toBe(500);
    expect(documentWrites()).toHaveLength(0);
  });
});

test.each(['organization_admin', 'admin'] as const)('%s writes with no extra lookup, as before', async (role) => {
  as(role);
  expect((await patch(approveAthleteDocument)).status).toBe(200);
  expect((await patch(completeIndexingOfAthleteDocument)).status).toBe(200);
  expect(mockQueryOne).toHaveBeenCalledTimes(2);
  expect(documentWrites()).toHaveLength(2);
});

test('organization_admin, indexing a document that is not there, gets the answer it always got', async () => {
  as('organization_admin');
  mockQueryOne.mockResolvedValue(null as never);
  expect((await patch(completeIndexingOfAthleteDocument)).status).toBe(500);
});

test('a coach is refused by both methods, as before', async () => {
  as('coach');
  expect((await getQueue()).status).toBe(403);
  expect((await patch(approveAthleteDocument)).status).toBe(403);
  expect(mockQuery).not.toHaveBeenCalled();
  expect(mockQueryOne).not.toHaveBeenCalled();
});
