// API authorization audit, 2026-12-24 (docs/current/API_AUTHZ_AUDIT_2026-12-24.md).
//
// F-02 and F-03 (HIGH). The evidence review route admits platform_owner on the
// gym shelf (OD-2026-10-02-013 answer 5A, approval "as today"). The gym shelf
// also holds documents FILED AGAINST AN ATHLETE (subject_id set), and neither
// the queue read nor the review write looks at subject_id: the platform owner
// is sent the document's name and the athlete's id (F-02) and may approve,
// reject or index it (F-03). ORGANIZATION_ROLE_MODEL.md: "Never write a
// platform_owner exemption into an athlete-scoped route."
//
// The route runs against the REAL shadowLibrary helpers here, with only the
// database module replaced, so a fix in the route or in the helper is seen.
//
// The three cases were `test.failing` expected failures while the hole was
// open. PR #3047 closed it on main (merged 2026-12-25). Jest then reported
// "Failing test passed" for the two F-03 cases and `.failing` was removed.
// The F-02 fix is a SQL predicate, which this file's first fake database
// could not see, so that case kept failing with the hole closed: the fake
// below now applies the predicate, copied from PR #3047's
// route.platformOwnerSubject.test.ts as that pull request's body asked, and
// `.failing` was removed there too. The SQL itself is proved on a real
// database in PR #3047's platformOwnerAthleteDocuments.pg.test.ts.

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
  // The documents select carries the predicate PR #3047 added; the fake
  // applies it the way the database would.
  mockQuery.mockImplementation(async (sql: string, params: unknown[] = []) => {
    if (!/from\s+pilot\.shadow_library_documents/i.test(sql)) return [] as never;
    const gymWideOnly = sql.includes('(not $3::boolean or d.subject_id is null)') && params[2] === true;
    return (gymWideOnly ? [GYM_DOCUMENT] : [ATHLETE_DOCUMENT, GYM_DOCUMENT]) as never;
  });
  // Every single-row statement finds the athlete-filed document.
  mockQueryOne.mockResolvedValue({ ...ATHLETE_DOCUMENT, organization_id: 'org-a' } as never);
});

// Positive controls. They pin the path the F-02 and F-03 cases walk: the real
// helper, this gym, this document. If one of these breaks, those cases
// prove nothing.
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
// answer 5A). These two controls hold that, so the cases below cannot be
// passed by simply taking the role off the route.
test('control: the platform owner is sent the gym shelf queue', async () => {
  as('platform_owner');
  const response = await getQueue();
  expect(response.status).toBe(200);
  expect(await response.text()).toContain('doc_gym');
});

test('control: the platform owner may approve a gym-wide document', async () => {
  as('platform_owner');
  mockQueryOne.mockResolvedValue({ ...GYM_DOCUMENT, organization_id: 'org-a' } as never);
  const response = await patch({ ...approveAthleteDocument, entityId: 'doc_gym' });
  expect(response.status).toBe(200);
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

// A refusal (4xx) with nothing written. A 500 is not a refusal.
function expectRefusedWithoutWrite(response: Response): void {
  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(response.status).toBeLessThan(500);
  expect(documentWrites()).toHaveLength(0);
}

test('F-03: the platform owner cannot approve a document filed against an athlete', async () => {
  as('platform_owner');
  expectRefusedWithoutWrite(await patch(approveAthleteDocument));
});

test('F-03: the platform owner cannot complete indexing of a document filed against an athlete', async () => {
  as('platform_owner');
  expectRefusedWithoutWrite(await patch(completeIndexingOfAthleteDocument));
});
