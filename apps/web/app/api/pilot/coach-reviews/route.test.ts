import { NextRequest } from 'next/server';

import { POST } from './route';
import { requirePrincipal } from '@/src/server/pilot/http';
import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { getCoachReviewById, getSessionAthleteId, upsertCoachReview } from '@/src/server/pilot/entities';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { validateCoachReviewPayload } from '@/src/server/pilot/validation';

jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requirePrincipal: jest.fn(),
}));
jest.mock('@/src/server/pilot/access', () => ({
  ...jest.requireActual('@/src/server/pilot/access'),
  assertActorCanAccessAthlete: jest.fn(),
}));
jest.mock('@/src/server/pilot/entities', () => ({
  getCoachReviewById: jest.fn(),
  getSessionAthleteId: jest.fn(),
  upsertCoachReview: jest.fn(),
}));
// Proven on a real database in gymReferences.pg.test.ts and gymWriteIsolation.pg.test.ts.
jest.mock('@/src/server/pilot/gymReferences', () => ({ assertCoachOfGym: jest.fn().mockResolvedValue(undefined) }));
jest.mock('@/src/server/pilot/audit', () => ({ writePilotAuditEvent: jest.fn().mockResolvedValue(undefined) }));
jest.mock('@/src/server/pilot/validation', () => ({ validateCoachReviewPayload: jest.fn() }));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockAccess = assertActorCanAccessAthlete as jest.Mock;
const mockGetReview = getCoachReviewById as jest.Mock;
const mockGetSessionAthleteId = getSessionAthleteId as jest.Mock;
const mockUpsert = upsertCoachReview as jest.Mock;
const mockValidate = validateCoachReviewPayload as jest.Mock;

const PAYLOAD = {
  review_id: 'rev-1',
  session_id: 'sess-A',
  coach_id: 'acct-coach',
  decision: 'approved',
  notes: 'looks good',
  approved_flag: true,
  created_at: '2026-08-25T00:00:00Z',
  updated_at: '2026-08-25T00:00:00Z',
};

function principal() {
  return {
    accountId: 'acct-coach',
    role: 'coach',
    organizationId: 'org-a',
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'microsoft',
  };
}

function request() {
  return new NextRequest('http://localhost/api/pilot/coach-reviews', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(PAYLOAD),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRequirePrincipal.mockResolvedValue(principal());
  mockValidate.mockReturnValue(PAYLOAD);
  mockAccess.mockResolvedValue(undefined);
  mockGetSessionAthleteId.mockResolvedValue('ath-A');
  mockGetReview.mockResolvedValue(null);
  mockUpsert.mockResolvedValue(undefined);
});

describe('coach-reviews create authorizes the STORED review owner before overwriting it', () => {
  // The bug: the create route authorized only the PAYLOAD's session athlete, then
  // called an UPDATE-first upsert keyed on (organization_id, review_id). So a coach
  // with access to their own athlete could supply an EXISTING review_id belonging to
  // another athlete's session and overwrite that athlete's review-clearance record.
  // The create path must resolve the STORED review's owner and authorize it (and
  // compare-and-set on it) before any write -- the same shape the update route and
  // #624's session/goal create routes already use.
  test('a coach cannot overwrite another athlete’s review by supplying its id; nothing is written', async () => {
    mockGetReview.mockResolvedValue({
      review_id: 'rev-1',
      session_id: 'sess-B',
      coach_id: 'acct-other',
      decision: 'approved',
      notes: '',
      approved_flag: true,
      created_at: 'x',
      updated_at: 'x',
    });
    mockGetSessionAthleteId.mockImplementation(async (_org: string, sid: string) =>
      sid === 'sess-A' ? 'ath-A' : 'ath-B',
    );
    mockAccess.mockImplementation(async (_p: unknown, athleteId: string) => {
      if (athleteId === 'ath-B') throw new Error('Forbidden: not your athlete');
    });

    const response = await POST(request());

    expect(response.status).toBe(403);
    expect(mockAccess).toHaveBeenCalledWith(expect.anything(), 'ath-B');
    expect(mockUpsert).not.toHaveBeenCalled();
    expect(writePilotAuditEvent).not.toHaveBeenCalled();
  });

  test('a genuinely new review is create-only and audited', async () => {
    mockGetReview.mockResolvedValue(null);

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(mockUpsert).toHaveBeenCalledWith('org-a', PAYLOAD, { mode: 'create' });
    expect(writePilotAuditEvent).toHaveBeenCalledTimes(1);
    expect(writePilotAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event_type: 'create', entity_type: 'coach_review' }),
    );
  });

  test('overwriting a review the coach CAN reach is a compare-and-set on the stored session', async () => {
    mockGetReview.mockResolvedValue({
      review_id: 'rev-1',
      session_id: 'sess-A',
      coach_id: 'acct-coach',
      decision: 'pending',
      notes: '',
      approved_flag: false,
      created_at: 'x',
      updated_at: 'x',
    });
    mockGetSessionAthleteId.mockResolvedValue('ath-A');

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(mockUpsert).toHaveBeenCalledWith('org-a', PAYLOAD, { mode: 'update', expectedSessionId: 'sess-A' });
    // The verb has to follow the branch. This route is an upsert and logged a
    // hardcoded 'create' for both, so every edit made through CoachWorkspace --
    // the only wired write path for coach reviews -- was recorded in
    // pilot.audit_events as a creation. The count was asserted before; the verb
    // was not, which is why nothing caught it.
    expect(writePilotAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event_type: 'update', entity_type: 'coach_review' }),
    );
  });
});

describe('only the author or an org admin may edit a coach review (CL-A14)', () => {
  // Owner decision (Jason, relayed by overwatch 2026-10-06): "Author + org
  // admin". Reaching the athlete is not enough: before this, a second coach who
  // could reach the athlete saved over the first coach's review AND became its
  // author, because the update wrote the payload's coach_id.
  const AUTHORED_BY_OTHER = {
    review_id: 'rev-1',
    session_id: 'sess-A',
    coach_id: 'acct-other-coach',
    decision: 'pending',
    notes: 'their words',
    approved_flag: false,
    created_at: 'x',
    updated_at: 'x',
  };

  test('another coach who CAN reach the athlete is refused and nothing is written', async () => {
    mockGetReview.mockResolvedValue(AUTHORED_BY_OTHER);

    const response = await POST(request());

    expect(response.status).toBe(403);
    expect(mockUpsert).not.toHaveBeenCalled();
    expect(writePilotAuditEvent).not.toHaveBeenCalled();
  });

  test('an org admin may edit it, and the author stays the coach who wrote it', async () => {
    mockRequirePrincipal.mockResolvedValue({ ...principal(), accountId: 'acct-admin', role: 'organization_admin' });
    mockGetReview.mockResolvedValue(AUTHORED_BY_OTHER);
    mockValidate.mockReturnValue({ ...PAYLOAD, coach_id: 'acct-admin' });

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(mockUpsert).toHaveBeenCalledWith(
      'org-a',
      expect.objectContaining({ review_id: 'rev-1', coach_id: 'acct-other-coach' }),
      { mode: 'update', expectedSessionId: 'sess-A' },
    );
    // The audit row names who actually made the edit.
    expect(writePilotAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event_type: 'update', actor_account_id: 'acct-admin' }),
    );
  });
});

describe('a coach review stays on the session it was written about (CL-A14)', () => {
  test('the author cannot move their review to another session; nothing is written', async () => {
    // Stored on sess-A2; the payload names sess-A, a session the author can
    // also reach. Before, the update wrote the payload's session_id.
    mockGetReview.mockResolvedValue({
      review_id: 'rev-1',
      session_id: 'sess-A2',
      coach_id: 'acct-coach',
      decision: 'pending',
      notes: '',
      approved_flag: false,
      created_at: 'x',
      updated_at: 'x',
    });

    const response = await POST(request());

    expect(response.status).toBe(400);
    expect(mockUpsert).not.toHaveBeenCalled();
    expect(writePilotAuditEvent).not.toHaveBeenCalled();
  });
});
