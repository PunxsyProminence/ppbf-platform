import { NextRequest } from 'next/server';

import { GET, POST } from './route';
import { guardianMayMarkDone, readsFullCompletions } from '@/src/server/pilot/progression';
import { ForbiddenError } from '@/src/server/pilot/errors';
import { query, queryOne, withTransaction } from '@/src/server/pilot/db';
import { requirePrincipal } from '@/src/server/pilot/http';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
  // recordCompletion inserts the log and recomputes assignment percentage in
  // one transaction. The fake hands the callback a client whose query() is the
  // same spy, so call assertions stay meaningful.
  withTransaction: jest.fn(),
}));

jest.mock('@/src/server/pilot/audit', () => ({ writePilotAuditEvent: jest.fn() }));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockQuery = query as jest.Mock;
const mockQueryOne = queryOne as jest.Mock;
const mockWithTransaction = withTransaction as jest.Mock;

beforeEach(() => {
  // A transaction client returns the pg Result shape ({ rows }), unlike the
  // module's query() which returns the rows array directly.
  mockWithTransaction.mockImplementation(
    (work: (client: { query: jest.Mock }) => Promise<unknown>) =>
      work({
        query: jest.fn(async (...args: unknown[]) => ({
          rows: (await mockQuery(...args)) ?? [],
        })) as jest.Mock,
      }),
  );
});

afterEach(() => {
  jest.clearAllMocks();
});

function principal(overrides: Partial<PilotPrincipal>): PilotPrincipal {
  return {
    accountId: 'acct-1',
    role: 'athlete',
    organizationId: 'org-1',
    athleteId: 'ath-1',
    sessionToken: 'token',
    authProvider: 'ppbf_local',
    ...overrides,
  };
}

const assignmentRow = (overrides: Record<string, unknown> = {}) => ({
  assignment_id: 'asg-1',
  gap_id: 'gap-1',
  athlete_id: 'ath-1',
  drill_name: 'drill',
  drill_description: 'desc',
  drill_difficulty: 'intermediate',
  rep_count: null,
  duration_minutes: null,
  frequency_per_week: null,
  due_date: null,
  status: 'assigned',
  completion_percentage: 0,
  created_at: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

function getRequest(query_?: string) {
  return new NextRequest(`http://localhost/api/pilot/progression/completions${query_ ? `?${query_}` : ''}`);
}

function postRequest(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/pilot/progression/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('GET /api/pilot/progression/completions', () => {
  test('401 when unauthenticated', async () => {
    mockRequirePrincipal.mockRejectedValueOnce(new Error('Unauthorized'));
    const res = await GET(getRequest('assignment_id=asg-1'));
    expect(res.status).toBe(401);
  });

  test('403 for a role that cannot view completions', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'volunteer' }));
    const res = await GET(getRequest('assignment_id=asg-1'));
    expect(res.status).toBe(403);
  });

  test('linked parent can view completions for their athlete', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'parent', athleteId: null }));
    mockQueryOne
      .mockResolvedValueOnce(assignmentRow())
      .mockResolvedValueOnce({ athlete_id: 'ath-1' }); // guardian link found
    mockQuery.mockResolvedValueOnce([]);
    const res = await GET(getRequest('assignment_id=asg-1'));
    expect(res.status).toBe(200);
  });

  // A logged entry's notes are free text a coach may have written (POST admits
  // coaches recording and verifying). Families get display facts, never staff
  // notes: a guardian is sent each entry from named fields, without notes.
  const loggedEntry = {
    completion_id: 'c1',
    assignment_id: 'asg-1',
    completed_at: '2026-10-10T15:00:00.000Z',
    reps_completed: 12,
    notes: 'Coach: watch the left hand, flinches under pressure',
    verification_status: 'verified',
    verified_at: '2026-10-10T16:00:00.000Z',
  };

  test('a linked parent gets each entry without its notes, absent from the bytes', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'parent', athleteId: null }));
    mockQueryOne
      .mockResolvedValueOnce(assignmentRow())
      .mockResolvedValueOnce({ athlete_id: 'ath-1' }); // guardian link found
    // Two entries, and each carries a column the projection does not name: a
    // copy-everything-but-notes projection would pass it through to a family.
    mockQuery.mockResolvedValueOnce([
      { ...loggedEntry, recorded_by_account_id: 'acct-coach-9' },
      { ...loggedEntry, completion_id: 'c2', notes: 'second note', recorded_by_account_id: 'acct-coach-9' },
    ]);
    const res = await GET(getRequest('assignment_id=asg-1'));
    expect(res.status).toBe(200);
    const text = await res.text();
    const family = {
      completion_id: 'c1',
      assignment_id: 'asg-1',
      completed_at: '2026-10-10T15:00:00.000Z',
      reps_completed: 12,
      verification_status: 'verified',
      verified_at: '2026-10-10T16:00:00.000Z',
    };
    expect(JSON.parse(text)).toEqual({ items: [family, { ...family, completion_id: 'c2' }] });
    expect(text).not.toContain('notes');
    expect(text).not.toContain('left hand');
    expect(text).not.toContain('second note');
    expect(text).not.toContain('acct-coach-9');
  });

  test('who is sent the whole entry is a named list: the athlete and staff, and no other role', () => {
    for (const role of ['athlete', 'coach', 'admin', 'organization_admin']) expect(readsFullCompletions(role)).toBe(true);
    for (const role of ['parent', 'guardian', 'volunteer', 'board', 'platform_owner', '']) expect(readsFullCompletions(role)).toBe(false);
  });

  test('the athlete and staff still get the notes', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: 'ath-1' }));
    mockQueryOne
      .mockResolvedValueOnce(assignmentRow())
      .mockResolvedValueOnce({ athlete_id: 'ath-1' });
    mockQuery.mockResolvedValueOnce([{ ...loggedEntry }]);
    const athleteRes = await GET(getRequest('assignment_id=asg-1'));
    expect((await athleteRes.json()).items[0].notes).toBe(loggedEntry.notes);

    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach', athleteId: null }));
    mockQueryOne
      .mockResolvedValueOnce(assignmentRow())
      .mockResolvedValueOnce({ athlete_id: 'ath-1' });
    mockQuery.mockResolvedValueOnce([{ ...loggedEntry }]);
    const coachRes = await GET(getRequest('assignment_id=asg-1'));
    expect((await coachRes.json()).items[0].notes).toBe(loggedEntry.notes);
  });

  test('unlinked parent gets hidden not-found', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'parent', athleteId: null }));
    mockQueryOne
      .mockResolvedValueOnce(assignmentRow())
      .mockResolvedValueOnce(null); // no guardian link
    const res = await GET(getRequest('assignment_id=asg-1'));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Not found' });
  });

  test('400 when assignment_id is missing', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    const res = await GET(getRequest());
    expect(res.status).toBe(400);
  });

  test('nonexistent assignment returns hidden not-found', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQueryOne.mockResolvedValueOnce(null);
    const res = await GET(getRequest('assignment_id=does-not-exist'));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Not found' });
  });

  test('cross-athlete access (unassigned coach) returns the same hidden not-found response', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach', athleteId: null }));
    mockQueryOne
      .mockResolvedValueOnce(assignmentRow({ athlete_id: 'ath-other' }))
      .mockResolvedValueOnce(null);
    const res = await GET(getRequest('assignment_id=asg-1'));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Not found' });
  });

  test('athlete can view completions for their own assignment', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: 'ath-1' }));
    mockQueryOne.mockResolvedValueOnce(assignmentRow());
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }); // live athlete row (assertActorCanAccessAthlete)
    mockQuery.mockResolvedValueOnce([{ completion_id: 'c1' }]);
    const res = await GET(getRequest('assignment_id=asg-1'));
    expect(res.status).toBe(200);
  });

  test('assigned coach can view completions', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach', athleteId: null }));
    mockQueryOne
      .mockResolvedValueOnce(assignmentRow())
      .mockResolvedValueOnce({ athlete_id: 'ath-1' });
    mockQuery.mockResolvedValueOnce([]);
    const res = await GET(getRequest('assignment_id=asg-1'));
    expect(res.status).toBe(200);
  });
});

describe('POST /api/pilot/progression/completions', () => {
  test('403 when athlete records a completion for another athlete (cross-athlete)', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: 'ath-1' }));
    const res = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-other' }));
    expect(res.status).toBe(403);
  });

  test('rejects when the assignment does not belong to the specified athlete', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: 'ath-1' }));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }); // live athlete row (assertActorCanAccessAthlete)
    mockQueryOne.mockResolvedValueOnce(assignmentRow({ athlete_id: 'ath-other' }));
    const res = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-1' }));
    expect(res.status).toBe(400);
  });

  test('athlete can record their own completion', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: 'ath-1' }));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }); // live athlete row (assertActorCanAccessAthlete)
    mockQueryOne.mockResolvedValueOnce(assignmentRow());
    // recordCompletion transaction: lock + status check → insert → lock
    // assignment → count → update %
    mockQuery
      .mockResolvedValueOnce([{ status: 'assigned' }])
      .mockResolvedValueOnce([{ completion_id: 'c1', assignment_id: 'asg-1', verification_status: 'pending' }])
      .mockResolvedValueOnce([{ frequency_per_week: null, status: 'assigned' }])
      .mockResolvedValueOnce([{ n: '1' }])
      .mockResolvedValueOnce([]);
    const res = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-1' }));
    expect(res.status).toBe(201);
    expect((await res.json()).completion_id).toBe('c1');
  });

  test('a completion_key that is not a UUID is refused before any write (TRAIN-3)', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: 'ath-1' }));
    const res = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-1', completion_key: 'not-a-uuid' }));
    expect(res.status).toBe(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('a UUID completion_key is stored as the completion id, so a retry is the same row (TRAIN-3)', async () => {
    const key = '11111111-1111-4111-8111-111111111111';
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: 'ath-1' }));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    mockQueryOne.mockResolvedValueOnce(assignmentRow());
    mockQuery
      .mockResolvedValueOnce([{ status: 'assigned' }]) // lock
      .mockResolvedValueOnce([]) // no stored row for the key
      .mockResolvedValueOnce([{ completion_id: `completion_${key}`, assignment_id: 'asg-1', verification_status: 'pending' }])
      .mockResolvedValueOnce([{ frequency_per_week: null, status: 'assigned' }])
      .mockResolvedValueOnce([{ n: '1' }])
      .mockResolvedValueOnce([]);
    const res = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-1', completion_key: key.toUpperCase() }));
    expect(res.status).toBe(201);
    const insert = mockQuery.mock.calls.find(([sql]) => String(sql).includes('insert into pilot.assignment_completions'));
    expect(insert?.[1][0]).toBe(`completion_${key}`);
  });

  test('403 when an unassigned coach tries to verify a completion', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach', athleteId: null }));
    mockQueryOne.mockResolvedValueOnce(null);
    const res = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-other', verify: true, verified: true }));
    expect(res.status).toBe(403);
  });

  test('assigned coach can record and verify a completion', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach', athleteId: null }));
    mockQueryOne
      .mockResolvedValueOnce({ athlete_id: 'ath-1' }) // assertCoachAssignedToAthlete
      .mockResolvedValueOnce(assignmentRow()); // getDrillAssignmentById
    mockQuery
      .mockResolvedValueOnce([{ status: 'assigned' }]) // lock + status check, before the insert
      .mockResolvedValueOnce([{ completion_id: 'c1', assignment_id: 'asg-1', verification_status: 'pending' }]) // insert
      .mockResolvedValueOnce([{ frequency_per_week: null, status: 'assigned' }]) // lock assignment
      .mockResolvedValueOnce([{ n: '1' }]) // count
      .mockResolvedValueOnce([]) // update percentage
      .mockResolvedValueOnce([{ athlete_id: 'ath-1', verification_status: 'pending', verified_by_account_id: null, verified_at: null }]) // verifyCompletion reads the row for update
      .mockResolvedValueOnce([{ completion_id: 'c1', assignment_id: 'asg-1', verification_status: 'verified' }]); // verifyCompletion
    const res = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-1', verify: true, verified: true }));
    expect(res.status).toBe(201);
    // CX-4: the body is the row as it stands after verification, not the
    // pending row the insert returned.
    expect((await res.json()).verification_status).toBe('verified');
  });

  test('assigned coach recording a disputed completion gets the disputed row back', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach', athleteId: null }));
    mockQueryOne
      .mockResolvedValueOnce({ athlete_id: 'ath-1' })
      .mockResolvedValueOnce(assignmentRow());
    mockQuery
      .mockResolvedValueOnce([{ status: 'assigned' }])
      .mockResolvedValueOnce([{ completion_id: 'c1', assignment_id: 'asg-1', verification_status: 'pending' }])
      .mockResolvedValueOnce([{ frequency_per_week: null, status: 'assigned' }])
      .mockResolvedValueOnce([{ n: '1' }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ athlete_id: 'ath-1', verification_status: 'pending', verified_by_account_id: null, verified_at: null }])
      .mockResolvedValueOnce([{ completion_id: 'c1', assignment_id: 'asg-1', verification_status: 'disputed' }]);
    const res = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-1', verify: true, verified: false }));
    expect(res.status).toBe(201);
    expect((await res.json()).verification_status).toBe('disputed');
  });

  test('a verification that matches no row after the insert is an error, not a pending row passed off as done', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach', athleteId: null }));
    mockQueryOne
      .mockResolvedValueOnce({ athlete_id: 'ath-1' })
      .mockResolvedValueOnce(assignmentRow());
    mockQuery
      .mockResolvedValueOnce([{ status: 'assigned' }])
      .mockResolvedValueOnce([{ completion_id: 'c1', assignment_id: 'asg-1', verification_status: 'pending' }])
      .mockResolvedValueOnce([{ frequency_per_week: null, status: 'assigned' }])
      .mockResolvedValueOnce([{ n: '1' }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    const res = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-1', verify: true, verified: true }));
    expect(res.status).toBe(500);
  });

  test('assigned coach can verify an existing pending completion without creating a new log', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach', athleteId: null }));
    mockQuery
      .mockResolvedValueOnce([
        { completion_id: 'c1', assignment_id: 'asg-1', athlete_id: 'ath-1' },
      ]) // getCompletionById ownership check, before any write
      .mockResolvedValueOnce([{ athlete_id: 'ath-1', verification_status: 'pending', verified_by_account_id: null, verified_at: null }]) // verifyCompletion reads the row for update
      .mockResolvedValueOnce([
        {
          completion_id: 'c1',
          assignment_id: 'asg-1',
          completed_at: '2026-01-02T00:00:00.000Z',
          reps_completed: 10,
          notes: 'felt good',
          verification_status: 'verified',
          verified_at: '2026-01-02T01:00:00.000Z',
        },
      ]); // verifyCompletion update returning
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }); // assertCoachAssignedToAthlete
    const res = await POST(
      postRequest({ completion_id: 'c1', athlete_id: 'ath-1', verify: true, verified: true }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.verification_status).toBe('verified');
  });

  test("a completion belonging to a different athlete is refused before any write", async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach', athleteId: null }));
    // The completion exists in this organization, but it is ath-other's. The
    // old order flipped verification_status first and 404'd after; the row
    // must now come back untouched, so no update statement may run at all.
    mockQuery.mockResolvedValueOnce([
      { completion_id: 'c1', assignment_id: 'asg-2', athlete_id: 'ath-other' },
    ]); // getCompletionById ownership check
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }); // assertCoachAssignedToAthlete
    const res = await POST(
      postRequest({ completion_id: 'c1', athlete_id: 'ath-1', verify: true, verified: true }),
    );
    expect(res.status).toBe(404);
    const updates = mockQuery.mock.calls.filter(([sql]) => String(sql).includes('update'));
    expect(updates).toHaveLength(0);
  });
});

// A-FIN-06, owner decision 2026-09-22: "the athlete can't log new completions
// on cancelled work", and completions already logged stay as history. Before
// this, the record branch wrote a completion whatever the assignment's status
// -- only touchAssignmentProgress skipped cancelled work, AFTER the log was in.
describe('POST /api/pilot/progression/completions -- no new logs on cancelled work', () => {
  const inserts = () => mockQuery.mock.calls.filter(([sql]) => /insert into pilot\.assignment_completions/.test(String(sql)));

  test('an athlete cannot log a completion against cancelled work, and nothing is written', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: 'ath-1' }));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }); // live athlete row (assertActorCanAccessAthlete)
    mockQueryOne.mockResolvedValueOnce(assignmentRow({ status: 'cancelled' }));

    const res = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-1', notes: 'did it anyway' }));

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: 'This work was cancelled, so a new completion cannot be logged against it. Completions already logged are kept.',
      code: 'ASSIGNMENT_CANCELLED',
    });
    expect(mockWithTransaction).not.toHaveBeenCalled();
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('a coach cannot record-and-verify a new completion on cancelled work either', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach', athleteId: null }));
    mockQueryOne
      .mockResolvedValueOnce({ athlete_id: 'ath-1' }) // assertCoachAssignedToAthlete
      .mockResolvedValueOnce(assignmentRow({ status: 'cancelled' })); // getDrillAssignmentById

    const res = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-1', verify: true, verified: true }));

    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('ASSIGNMENT_CANCELLED');
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('work cancelled after the route read it is still refused, by the writer, before its insert', async () => {
    // The route saw open work; a coach's cancel committed before the
    // transaction locked the row. The writer's own locked read is what
    // catches it, and it throws before the insert, so the rollback leaves
    // nothing behind.
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: 'ath-1' }));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }); // live athlete row (assertActorCanAccessAthlete)
    mockQueryOne.mockResolvedValueOnce(assignmentRow({ status: 'in_progress' }));
    mockQuery.mockResolvedValueOnce([{ status: 'cancelled' }]); // lock + status check

    const res = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-1' }));

    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('ASSIGNMENT_CANCELLED');
    expect(inserts()).toHaveLength(0);
    const [lockSql, lockParams] = mockQuery.mock.calls[0];
    expect(String(lockSql)).toMatch(/from pilot\.drill_assignments\s+where organization_id = \$1 and assignment_id = \$2\s+for update/);
    expect(lockParams).toEqual(['org-1', 'asg-1']);
  });

  test('open work still takes a new completion, and the status is checked under the lock before the insert', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: 'ath-1' }));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }); // live athlete row (assertActorCanAccessAthlete)
    mockQueryOne.mockResolvedValueOnce(assignmentRow({ status: 'in_progress' }));
    mockQuery
      .mockResolvedValueOnce([{ status: 'in_progress' }]) // lock + status check
      .mockResolvedValueOnce([{ completion_id: 'c2', assignment_id: 'asg-1', verification_status: 'pending' }]) // insert
      .mockResolvedValueOnce([{ frequency_per_week: 4, status: 'in_progress' }]) // lock assignment
      .mockResolvedValueOnce([{ n: '2' }]) // count
      .mockResolvedValueOnce([]); // update percentage

    const res = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-1' }));

    expect(res.status).toBe(201);
    const order = mockQuery.mock.calls.map(([sql]) => String(sql));
    expect(order[0]).toContain('for update');
    expect(order[1]).toContain('insert into pilot.assignment_completions');
    expect(inserts()).toHaveLength(1);
  });

  test('verifying or disputing a completion already logged on cancelled work is unchanged: cancelling never blocks it or reopens the work', async () => {
    // Those logs are the cancelled work's history, and a coach still reviews
    // them. The verify branch reads the completion and flips it. The flip
    // then recomputes the assignment's progress (a dispute stops counting,
    // owner ruling 2026-10-05); that recompute leaves cancelled work alone,
    // so nothing is written to the assignment.
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach', athleteId: null }));
    mockQuery
      .mockResolvedValueOnce([{ completion_id: 'c1', assignment_id: 'asg-cancelled', athlete_id: 'ath-1' }]) // getCompletionById
      .mockResolvedValueOnce([{ athlete_id: 'ath-1', verification_status: 'verified', verified_by_account_id: 'acct-1', verified_at: null }]) // verifyCompletion reads the row for update
      .mockResolvedValueOnce([
        {
          completion_id: 'c1',
          assignment_id: 'asg-cancelled',
          completed_at: '2026-09-20T00:00:00.000Z',
          reps_completed: 12,
          notes: 'before it was cancelled',
          verification_status: 'disputed',
          verified_at: '2026-09-22T01:00:00.000Z',
        },
      ]) // verifyCompletion
      .mockResolvedValueOnce([{ frequency_per_week: 4, status: 'cancelled' }]); // recompute: lock assignment
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }); // assertCoachAssignedToAthlete

    const res = await POST(postRequest({ completion_id: 'c1', athlete_id: 'ath-1', verify: true, verified: false }));

    expect(res.status).toBe(200);
    expect((await res.json()).verification_status).toBe('disputed');
    const everySql = [...mockQuery.mock.calls, ...mockQueryOne.mock.calls].map(([sql]) => String(sql));
    expect(everySql.some((sql) => sql.includes('update pilot.drill_assignments'))).toBe(false);
    expect(inserts()).toHaveLength(0);
  });
});

// RECOVERY HOMEWORK: A LINKED GUARDIAN MARKS IT DONE (lane REC-1, CAP-L-008;
// Overwatch GO on PR #2485). The one write a guardian has here: recovery work
// only, for their own linked child, the tick and nothing more, pending until a
// coach checks it, answered with the family projection.
describe('POST /api/pilot/progression/completions: a guardian marks recovery homework done', () => {
  const guardian = () => principal({ role: 'parent', athleteId: null, accountId: 'acct-guardian-1' });
  const recoveryRow = (overrides: Record<string, unknown> = {}) => assignmentRow({ is_recovery: true, ...overrides });
  const insertedEntry = {
    completion_id: 'c1',
    assignment_id: 'asg-1',
    completed_at: '2026-12-07T15:00:00.000Z',
    reps_completed: null,
    notes: '',
    verification_status: 'pending',
    verified_at: null,
  };

  function recordCompletionWrites() {
    mockQuery
      .mockResolvedValueOnce([{ status: 'assigned', drill_id: null }]) // lock + status check
      .mockResolvedValueOnce([insertedEntry]) // insert
      .mockResolvedValueOnce([{ frequency_per_week: 1, status: 'assigned' }]) // lock assignment
      .mockResolvedValueOnce([{ n: '1' }]) // count
      .mockResolvedValueOnce([]); // update percentage
  }

  test('a linked guardian marks recovery work done: written pending, no reps or notes, answered without notes', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(guardian());
    mockQueryOne
      .mockResolvedValueOnce({ athlete_id: 'ath-1' }) // guardian link found
      .mockResolvedValueOnce(recoveryRow()); // getDrillAssignmentById
    recordCompletionWrites();
    const res = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-1' }));
    expect(res.status).toBe(201);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      completion_id: 'c1',
      assignment_id: 'asg-1',
      completed_at: '2026-12-07T15:00:00.000Z',
      reps_completed: null,
      verification_status: 'pending',
      verified_at: null,
    });
    expect(text).not.toContain('notes');
    expect(text).not.toContain('medical');
    // The guardian link was checked as this guardian, for this child, in the
    // session's organization, before the work was read.
    expect(mockQueryOne.mock.calls[0][1]).toEqual(expect.arrayContaining(['org-1', 'acct-guardian-1', 'ath-1']));
    expect(mockQueryOne.mock.calls[1][1]).toEqual(['org-1', 'asg-1']);
    // The insert: pending, no reps, no notes, for this child in this gym.
    const insert = mockQuery.mock.calls.find(([sql]) => String(sql).includes('insert into pilot.assignment_completions'));
    expect(insert).toBeDefined();
    expect(String(insert![0])).toContain("'pending'");
    expect(insert![1].slice(1, 4)).toEqual(['org-1', 'asg-1', 'ath-1']);
    expect(insert![1].slice(5)).toEqual([null, '']);
    // Nothing was verified.
    expect(mockQuery.mock.calls.some(([sql]) => String(sql).includes('verified_by_account_id'))).toBe(false);
  });

  test('work that is not recovery work stays read-only for a guardian: refused, nothing written', async () => {
    for (const row of [assignmentRow({ is_recovery: false }), assignmentRow()]) {
      mockRequirePrincipal.mockResolvedValueOnce(guardian());
      mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }).mockResolvedValueOnce(row);
      const res = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-1' }));
      expect(res.status).toBe(403);
      expect((await res.json()).code).toBe('GUARDIAN_MARKS_RECOVERY_ONLY');
    }
    expect(mockWithTransaction).not.toHaveBeenCalled();
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('a guardian not linked to the child is refused before the work is read', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(guardian());
    mockQueryOne.mockResolvedValueOnce(null); // no guardian link (another family, another gym, or the child is 18)
    const res = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-other' }));
    expect(res.status).toBe(403);
    expect(mockQueryOne).toHaveBeenCalledTimes(1);
    expect(mockWithTransaction).not.toHaveBeenCalled();
  });

  test("another child's recovery work, or an id this gym does not hold, reads as not found and writes nothing", async () => {
    // Linked to ath-1, sending ath-1, but the assignment is a sibling's or another family's.
    mockRequirePrincipal.mockResolvedValueOnce(guardian());
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }).mockResolvedValueOnce(recoveryRow({ athlete_id: 'ath-2' }));
    const sibling = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-1' }));
    expect(sibling.status).toBe(404);
    // Another gym's id: the read is scoped to the session's organization and finds nothing.
    mockRequirePrincipal.mockResolvedValueOnce(guardian());
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }).mockResolvedValueOnce(null);
    const elsewhere = await POST(postRequest({ assignment_id: 'asg-other-gym', athlete_id: 'ath-1' }));
    expect(elsewhere.status).toBe(404);
    expect(mockQueryOne.mock.calls[3][1]).toEqual(['org-1', 'asg-other-gym']);
    expect(mockWithTransaction).not.toHaveBeenCalled();
  });

  test('a guardian sends the tick and nothing more: reps, notes and verification are refused before anything is read', async () => {
    const extras: Record<string, unknown>[] = [
      { reps_completed: 10 },
      { notes: 'done twice' },
      { verify: true, verified: true },
      { verified: false },
      { completion_id: 'c9', verify: true },
    ];
    for (const extra of extras) {
      mockRequirePrincipal.mockResolvedValueOnce(guardian());
      const res = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-1', ...extra }));
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe('GUARDIAN_TICK_ONLY');
    }
    expect(mockQueryOne).not.toHaveBeenCalled();
    expect(mockWithTransaction).not.toHaveBeenCalled();
  });

  test('closed recovery work (completed or closed not completed) takes no new tick from a guardian', async () => {
    for (const status of ['completed', 'incomplete']) {
      mockRequirePrincipal.mockResolvedValueOnce(guardian());
      mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }).mockResolvedValueOnce(recoveryRow({ status }));
      const res = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-1' }));
      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe('GUARDIAN_TICK_CLOSED_WORK');
    }
    expect(mockWithTransaction).not.toHaveBeenCalled();
  });

  test('cancelled recovery work takes no new tick', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(guardian());
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }).mockResolvedValueOnce(recoveryRow({ status: 'cancelled' }));
    const res = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-1' }));
    expect(res.status).toBe(409);
    expect(mockWithTransaction).not.toHaveBeenCalled();
  });

  test("a restriction refusal from the writer reaches a guardian as a plain sentence, with no medical wording", async () => {
    mockRequirePrincipal.mockResolvedValueOnce(guardian());
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }).mockResolvedValueOnce(recoveryRow());
    mockWithTransaction.mockRejectedValueOnce(
      new ForbiddenError('Not saved: A USA Boxing medical restriction is on file for this member.', 'MEDICAL_RESTRICTION'),
    );
    const res = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-1' }));
    expect(res.status).toBe(403);
    const text = await res.text();
    expect(text).not.toMatch(/medical|USA Boxing|restriction/i);
    expect(JSON.parse(text).code).toBe('GUARDIAN_TICK_NOT_SAVED');
  });

  test('guardianMayMarkDone is strictly true: anything that does not say recovery is not', () => {
    expect(guardianMayMarkDone({ is_recovery: true, is_life_skill: false })).toBe(true);
    for (const value of [false, undefined, null, 'true', 1]) {
      expect(guardianMayMarkDone({ is_recovery: value as unknown as boolean, is_life_skill: false })).toBe(false);
    }
  });
});

// LIFE-SKILL HOMEWORK: A LINKED GUARDIAN MARKS IT DONE (lane LIFE-1,
// CAP-L-009; Overwatch GO on PR #2487). REC-1's rule extended to one more kind
// of work: the same branch, the same checks in the same order, pending until a
// coach checks it, answered with the family projection.
describe('POST /api/pilot/progression/completions: a guardian marks life-skill homework done', () => {
  const guardian = () => principal({ role: 'parent', athleteId: null, accountId: 'acct-guardian-1' });
  const lifeSkillRow = (overrides: Record<string, unknown> = {}) =>
    assignmentRow({ is_recovery: false, is_life_skill: true, ...overrides });
  const insertedEntry = {
    completion_id: 'c2',
    assignment_id: 'asg-1',
    completed_at: '2026-12-07T16:00:00.000Z',
    reps_completed: null,
    notes: '',
    verification_status: 'pending',
    verified_at: null,
  };

  function recordCompletionWrites() {
    mockQuery
      .mockResolvedValueOnce([{ status: 'in_progress', drill_id: null }]) // lock + status check
      .mockResolvedValueOnce([insertedEntry]) // insert
      .mockResolvedValueOnce([{ frequency_per_week: 3, status: 'in_progress' }]) // lock assignment
      .mockResolvedValueOnce([{ n: '1' }]) // count
      .mockResolvedValueOnce([]); // update percentage
  }

  // THE LANE'S NAMED PASS/FAIL TEST (PR #2487).
  test('a linked guardian marks open life-skill homework done (pending); non-recovery, non-life-skill work is still refused', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(guardian());
    mockQueryOne
      .mockResolvedValueOnce({ athlete_id: 'ath-1' }) // guardian link found
      .mockResolvedValueOnce(lifeSkillRow({ status: 'in_progress' })); // getDrillAssignmentById
    recordCompletionWrites();
    const res = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-1' }));
    expect(res.status).toBe(201);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      completion_id: 'c2',
      assignment_id: 'asg-1',
      completed_at: '2026-12-07T16:00:00.000Z',
      reps_completed: null,
      verification_status: 'pending',
      verified_at: null,
    });
    expect(text).not.toContain('notes');
    // The link was checked as this guardian, for this child, in the session's
    // organization, before the work was read in that organization.
    expect(mockQueryOne.mock.calls[0][1]).toEqual(expect.arrayContaining(['org-1', 'acct-guardian-1', 'ath-1']));
    expect(mockQueryOne.mock.calls[1][1]).toEqual(['org-1', 'asg-1']);
    const insert = mockQuery.mock.calls.find(([sql]) => String(sql).includes('insert into pilot.assignment_completions'));
    expect(insert).toBeDefined();
    expect(String(insert![0])).toContain("'pending'");
    expect(insert![1].slice(1, 4)).toEqual(['org-1', 'asg-1', 'ath-1']);
    expect(insert![1].slice(5)).toEqual([null, '']);
    expect(mockQuery.mock.calls.some(([sql]) => String(sql).includes('verified_by_account_id'))).toBe(false);

    // Every other kind of work stays read-only to a guardian.
    mockQuery.mockClear();
    mockWithTransaction.mockClear();
    for (const row of [
      assignmentRow({ is_recovery: false, is_life_skill: false }),
      assignmentRow(),
      assignmentRow({ is_life_skill: 'true' }),
    ]) {
      mockRequirePrincipal.mockResolvedValueOnce(guardian());
      mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }).mockResolvedValueOnce(row);
      const refused = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-1' }));
      expect(refused.status).toBe(403);
      const answer = await refused.json();
      expect(answer.code).toBe('GUARDIAN_MARKS_RECOVERY_ONLY');
      expect(answer.error).toBe('Only recovery and life-skill homework can be marked done from home. The athlete logs other work.');
    }
    expect(mockWithTransaction).not.toHaveBeenCalled();
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('a guardian not linked to the child is refused before the life-skill work is read', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(guardian());
    mockQueryOne.mockResolvedValueOnce(null); // another family, another gym, or the child is 18
    const res = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-other' }));
    expect(res.status).toBe(403);
    expect(mockQueryOne).toHaveBeenCalledTimes(1);
    expect(mockWithTransaction).not.toHaveBeenCalled();
  });

  test("another child's life-skill work reads as not found and writes nothing", async () => {
    mockRequirePrincipal.mockResolvedValueOnce(guardian());
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }).mockResolvedValueOnce(lifeSkillRow({ athlete_id: 'ath-2' }));
    const res = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-1' }));
    expect(res.status).toBe(404);
    expect(mockWithTransaction).not.toHaveBeenCalled();
  });

  test('a guardian sends the tick and nothing more on life-skill work too', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(guardian());
    const res = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-1', reps_completed: 5, notes: 'did it at school' }));
    expect(res.status).toBe(400);
    const answer = await res.json();
    expect(answer.code).toBe('GUARDIAN_TICK_ONLY');
    expect(answer.error).toBe('A parent or guardian marks recovery or life-skill homework done and nothing more: reps_completed, notes not accepted.');
    expect(mockQueryOne).not.toHaveBeenCalled();
  });

  test('closed or cancelled life-skill work takes no new tick', async () => {
    for (const status of ['completed', 'incomplete']) {
      mockRequirePrincipal.mockResolvedValueOnce(guardian());
      mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }).mockResolvedValueOnce(lifeSkillRow({ status }));
      const res = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-1' }));
      expect(res.status).toBe(409);
      const answer = await res.json();
      expect(answer.code).toBe('GUARDIAN_TICK_CLOSED_WORK');
      expect(answer.error).toBe('This homework is already closed, so it cannot be marked done again.');
    }
    mockRequirePrincipal.mockResolvedValueOnce(guardian());
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }).mockResolvedValueOnce(lifeSkillRow({ status: 'cancelled' }));
    const cancelled = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-1' }));
    expect(cancelled.status).toBe(409);
    expect(mockWithTransaction).not.toHaveBeenCalled();
  });

  test('guardianMayMarkDone is strictly true for life-skill work: anything that does not say so is not', () => {
    expect(guardianMayMarkDone({ is_recovery: false, is_life_skill: true })).toBe(true);
    for (const value of [false, undefined, null, 'true', 1]) {
      expect(guardianMayMarkDone({ is_recovery: false, is_life_skill: value as unknown as boolean })).toBe(false);
    }
  });
});

describe('WATCHED-1: a coach logs what they watched, already verified', () => {
  const asg = () => mockQueryOne
    .mockResolvedValueOnce({ athlete_id: 'ath-1' }) // reach
    .mockResolvedValueOnce(assignmentRow());
  const writeChain = (finalStatus: string) => mockQuery
    .mockResolvedValueOnce([{ status: 'assigned' }])
    .mockResolvedValueOnce([{ completion_id: 'c1', assignment_id: 'asg-1', verification_status: 'pending' }])
    .mockResolvedValueOnce([{ frequency_per_week: null, status: 'assigned' }])
    .mockResolvedValueOnce([{ n: '1' }])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ athlete_id: 'ath-1', verification_status: 'pending', verified_by_account_id: null, verified_at: null }])
    .mockResolvedValueOnce([{ completion_id: 'c1', assignment_id: 'asg-1', verification_status: finalStatus }]);

  test('the one save stores a verified row, verified by the coach', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach', athleteId: null, accountId: 'coach-acct' }));
    asg();
    writeChain('verified');
    const res = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-1', reps_completed: 5, verify: true, verified: true }));
    expect(res.status).toBe(201);
    expect((await res.json()).verification_status).toBe('verified');
    const update = mockQuery.mock.calls.find(([sql]) => String(sql).includes('update pilot.assignment_completions'));
    expect(update?.[1]).toEqual(expect.arrayContaining(['verified', 'coach-acct']));
  });

  test('verify:true alone is stored as disputed (why the button sends verified:true)', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach', athleteId: null }));
    asg();
    writeChain('disputed');
    await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-1', verify: true }));
    const update = mockQuery.mock.calls.find(([sql]) => String(sql).includes('update pilot.assignment_completions'));
    expect(update?.[1][0]).toBe('disputed');
  });

  test.each([
    ['create-and-verify', { assignment_id: 'asg-1', athlete_id: 'ath-1', verify: true, verified: true }],
    ['flip', { completion_id: 'c1', athlete_id: 'ath-1', verify: true, verified: true }],
  ])('a coach cannot verify their own training (%s): refused before any read or write', async (_name, body) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach', athleteId: 'ath-1' }));
    const res = await POST(postRequest(body));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('Another coach needs to verify your own training.');
    expect(mockQuery).not.toHaveBeenCalled();
    expect(mockQueryOne).not.toHaveBeenCalled();
  });

  test('a coach with their own athlete link can still verify someone else', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach', athleteId: 'ath-coach' }));
    asg();
    writeChain('verified');
    const res = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-1', verify: true, verified: true }));
    expect(res.status).toBe(201);
  });

  test('an athlete logging their own work is not caught by the guard', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: 'ath-1' }));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }).mockResolvedValueOnce(assignmentRow());
    mockQuery
      .mockResolvedValueOnce([{ status: 'assigned' }])
      .mockResolvedValueOnce([{ completion_id: 'c1', assignment_id: 'asg-1', verification_status: 'pending' }])
      .mockResolvedValueOnce([{ frequency_per_week: null, status: 'assigned' }])
      .mockResolvedValueOnce([{ n: '1' }])
      .mockResolvedValueOnce([]);
    const res = await POST(postRequest({ assignment_id: 'asg-1', athlete_id: 'ath-1', verify: true, verified: true }));
    expect(res.status).toBe(201);
    expect((await res.json()).verification_status).toBe('pending');
  });
});
