jest.mock('./db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
  withTransaction: jest.fn(),
}));

import {
  bulkUpsertSchedulerAttendance,
  listPresentAthleteIdsForClass,
  listRegisteredAthleteIdsForClass,
  listSchedulerStore,
  upsertSchedulerAttendance,
  type SchedulerAttendance,
} from './schedulerDb';
import { query, withTransaction } from './db';
import { ValidationError } from './errors';
import { parseSchedulerReadScope } from './schedulerReadScope';

const mockQuery = query as jest.Mock;

afterEach(() => {
  jest.clearAllMocks();
});

function attendanceRecord(overrides: Partial<SchedulerAttendance> = {}): SchedulerAttendance {
  return {
    attendance_id: 'attendance-1',
    class_id: 'class-1',
    athlete_id: 'ATH-1',
    status: 'present',
    method: 'coach_override',
    checked_in_by_role: 'coach',
    checked_in_by_account_id: 'acct-coach-1',
    note: '',
    checked_in_at: '2026-08-06T12:00:00.000Z',
    updated_at: '2026-08-06T12:00:00.000Z',
    ...overrides,
  };
}

describe('bulkUpsertSchedulerAttendance', () => {
  test('does nothing for an empty batch -- no query at all', async () => {
    await bulkUpsertSchedulerAttendance('org-1', []);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  // The whole point of the rewrite: one round trip, not one per athlete, and
  // the database's own ON CONFLICT resolves existence atomically rather than
  // a select-then-write race the caller could lose.
  test('issues exactly one statement for the whole batch, via unnest arrays', async () => {
    mockQuery.mockResolvedValueOnce([]);
    const records = [
      attendanceRecord({ attendance_id: 'a-1', athlete_id: 'ATH-1', status: 'present' }),
      attendanceRecord({ attendance_id: 'a-2', athlete_id: 'ATH-2', status: 'absent' }),
    ];

    await bulkUpsertSchedulerAttendance('org-1', records);

    expect(mockQuery).toHaveBeenCalledTimes(1);
    const [sql, params] = mockQuery.mock.calls[0];
    expect(String(sql)).toContain('on conflict (organization_id, class_id, athlete_id) do update');
    expect(String(sql)).toContain('unnest($2::text[])');
    expect(params[0]).toBe('org-1');
    expect(params[1]).toEqual(['a-1', 'a-2']);
    expect(params[4]).toEqual(['present', 'absent']);
  });

  // attendance_id is deliberately not in the SET clause -- Postgres leaves an
  // unlisted column untouched on conflict, so an existing row keeps its own
  // id rather than being overwritten by whichever id this call generated.
  test('does not overwrite attendance_id on conflict', async () => {
    mockQuery.mockResolvedValueOnce([]);

    await bulkUpsertSchedulerAttendance('org-1', [attendanceRecord()]);

    const [sql] = mockQuery.mock.calls[0];
    const setClause = String(sql).split('do update')[1];
    expect(setClause).not.toContain('attendance_id');
  });
});

describe('upsertSchedulerAttendance (single record)', () => {
  // The previous body here was a SELECT then INSERT-or-UPDATE with no
  // transaction: two concurrent check-ins for the same (class, athlete) both
  // saw no row, both INSERTed, and the loser's unique-violation surfaced as
  // an unexplained 500 -- a double-tapped check-in button was enough. The
  // single record is now the one-element case of the same atomic ON CONFLICT
  // statement.
  test('is one atomic ON CONFLICT statement, never a select-then-write', async () => {
    mockQuery.mockResolvedValueOnce([]);

    await upsertSchedulerAttendance('org-1', attendanceRecord());

    expect(mockQuery).toHaveBeenCalledTimes(1);
    const [sql, params] = mockQuery.mock.calls[0];
    expect(String(sql)).not.toMatch(/^\s*select/i);
    expect(String(sql)).toContain('on conflict (organization_id, class_id, athlete_id) do update');
    expect(params[1]).toEqual(['attendance-1']);
  });
});

describe('listRegisteredAthleteIdsForClass', () => {
  test('returns only live registrations, scoped to org and class', async () => {
    mockQuery.mockResolvedValueOnce([{ athlete_id: 'ATH-1' }, { athlete_id: 'ATH-2' }]);

    const ids = await listRegisteredAthleteIdsForClass('org-1', 'class-1');

    expect(ids).toEqual(['ATH-1', 'ATH-2']);
    const [sql, params] = mockQuery.mock.calls[0];
    expect(String(sql)).toContain("status = 'registered'");
    expect(params).toEqual(['org-1', 'class-1']);
  });
});

describe('listPresentAthleteIdsForClass', () => {
  test('returns only Present marks of live athletes, scoped to org and class', async () => {
    mockQuery.mockResolvedValueOnce([{ athlete_id: 'ATH-1' }]);

    expect(await listPresentAthleteIdsForClass('org-1', 'class-1')).toEqual(['ATH-1']);
    const [sql, params] = mockQuery.mock.calls[0];
    expect(String(sql)).toContain("organization_id = $1 and class_id = $2 and status = 'present'");
    expect(String(sql)).toContain('deleted_athlete.deleted_at is not null');
    expect(params).toEqual(['org-1', 'class-1']);
  });
});

describe('resolveSchedulerCoachingRequest', () => {
  test('the UPDATE is org-scoped and CAS-guarded on pending', async () => {
    mockQuery.mockResolvedValueOnce([{ request_id: 'req-1' }]);

    const { resolveSchedulerCoachingRequest } = await import('./schedulerDb');
    const applied = await resolveSchedulerCoachingRequest({
      organizationId: 'org-1',
      requestId: 'req-1',
      status: 'approved',
      assignedCoachAccountId: 'acct-coach-9',
      resolvedAt: '2026-08-14T00:00:00.000Z',
    });

    expect(applied).toBe(true);
    const [sql, params] = mockQuery.mock.calls[0];
    // The CAS on 'pending' is what stops a second admin's racing decision
    // (or a replayed click) from silently overwriting a committed one; the
    // organization_id predicate is what keeps a guessed request_id from
    // resolving another gym's request.
    expect(sql).toMatch(/where organization_id = \$1 and request_id = \$2 and status = 'pending'/);
    expect(params).toEqual(['org-1', 'req-1', 'approved', 'acct-coach-9', '2026-08-14T00:00:00.000Z']);
  });

  test('a miss -- already resolved or cross-org -- applies nothing and reports false', async () => {
    mockQuery.mockResolvedValueOnce([]);

    const { resolveSchedulerCoachingRequest } = await import('./schedulerDb');
    const applied = await resolveSchedulerCoachingRequest({
      organizationId: 'org-1',
      requestId: 'req-other-org',
      status: 'declined',
      assignedCoachAccountId: null,
      resolvedAt: '2026-08-14T00:00:00.000Z',
    });

    expect(applied).toBe(false);
  });
});

/* SCHED-1 22B-F1 (Overwatch GO on #2597: "One transaction creates ..., registers
   ..., and records the class id in the approval's audit row"). The audit row is
   written with the transaction's own client, never the pool, so it commits or
   rolls back with the booking. The real-database harness shares one connection
   between the two, so this is pinned here. */
describe('approveCoachingRequestWithSession', () => {
  test('writes the approval audit row on the transaction client, after the class, registration and approval', async () => {
    const statements: string[] = [];
    const client = {
      query: jest.fn(async (sql: string) => {
        statements.push(sql.replace(/\s+/g, ' ').trim());
        if (/for update/.test(sql)) return { rows: [{ athlete_id: 'ath-1' }] };
        if (/> now\(\) as ahead/.test(sql)) return { rows: [{ ahead: true }] };
        return { rows: [] };
      }),
    };
    (withTransaction as jest.Mock).mockImplementationOnce(async (fn: (c: unknown) => Promise<unknown>) => fn(client));

    const { approveCoachingRequestWithSession } = await import('./schedulerDb');
    const outcome = await approveCoachingRequestWithSession({
      organizationId: 'org-1',
      requestId: 'req-1',
      assignedCoachAccountId: 'acct-coach',
      session: {
        class_id: 'class-x', title: 'Private session', start_at: '2099-01-15T23:00:00.000Z',
        end_at: '2099-01-16T00:00:00.000Z', location: 'Ring 2', scheduled_by_account_id: 'acct-admin',
      },
      registration: {
        registration_id: 'reg-x', requested_by_role: 'organization_admin', requested_by_account_id: 'acct-admin',
        parent_reviewed: false, created_at: 'now', updated_at: 'now',
      },
      resolvedAt: '2099-01-01T00:00:00.000Z',
      audit: {
        event_type: 'update', actor_account_id: 'acct-admin', actor_role: 'organization_admin', organization_id: 'org-1',
        entity_type: 'scheduler_coaching_request', entity_id: 'req-1',
        details: { action: 'coaching_request_approved', class_id: 'class-x' }, shadow_mirror: false,
      },
    });

    expect(outcome).toMatchObject({ outcome: 'approved', classId: 'class-x', registrationId: 'reg-x' });
    expect(mockQuery).not.toHaveBeenCalled();
    const at = (pattern: RegExp) => statements.findIndex((sql) => pattern.test(sql));
    const audit = at(/^insert into pilot\.audit_events/);
    expect(audit).toBeGreaterThan(at(/^insert into pilot\.scheduler_classes/));
    expect(audit).toBeGreaterThan(at(/^insert into pilot\.scheduler_registrations/));
    expect(audit).toBeGreaterThan(at(/^update pilot\.scheduler_coaching_requests/));
  });
});

/* SCHEDWIN-1: what one schedule read covers. A screen asks for less with
   from= or class_id=; asking for neither is the whole read; anything else is a
   400 that says what is wrong, never read as everything. */
describe('parseSchedulerReadScope', () => {
  const scope = (query: string) => parseSchedulerReadScope(new URLSearchParams(query));
  const refusal = (query: string) => {
    try {
      scope(query);
    } catch (error) {
      expect(error).toBeInstanceOf(ValidationError);
      return (error as Error).message;
    }
    throw new Error(`expected a refusal for "${query}"`);
  };

  test('no ask is the whole read', () => {
    expect(scope('')).toEqual({ kind: 'all' });
    expect(scope('unrelated=1')).toEqual({ kind: 'all' });
  });

  test('from is the start of that day on the gym clock, not UTC', () => {
    // Winter: the gym is UTC-5. Summer: UTC-4.
    expect(scope('from=2026-12-14')).toEqual({ kind: 'from', fromInstant: '2026-12-14T05:00:00.000Z' });
    expect(scope('from=2026-07-01')).toEqual({ kind: 'from', fromInstant: '2026-07-01T04:00:00.000Z' });
    // The day after the autumn clock change starts at UTC-5; the day of it, at UTC-4.
    expect(scope('from=2026-11-02')).toEqual({ kind: 'from', fromInstant: '2026-11-02T05:00:00.000Z' });
    expect(scope('from=2026-11-01')).toEqual({ kind: 'from', fromInstant: '2026-11-01T04:00:00.000Z' });
  });

  test('class_id names one class', () => {
    expect(scope('class_id=class-1')).toEqual({ kind: 'class', classId: 'class-1' });
    // Padding is not part of an id.
    expect(scope('class_id=+class-1+')).toEqual({ kind: 'class', classId: 'class-1' });
  });

  test.each([
    'from=',
    'from=%20',
    'from=2026-13-01',
    'from=2026-02-30',
    'from=2026-2-3',
    'from=yesterday',
    'from=2026-12-14T00:00:00',
    'from=2026-12-14&from=2026-12-15',
    'from=2026-12-14&from=2026-12-14',
    'from=0100-01-01',
    'from=1899-12-31',
    'from=0000-01-01',
    'from=12026-01-01',
  ])('a bad from is refused: %s', (query) => {
    expect(refusal(query)).toBe('from must be one gym day written YYYY-MM-DD');
  });

  test.each(['class_id=', 'class_id=%20%20', 'class_id=a&class_id=b', 'class_id=a&class_id=a'])(
    'a bad class_id is refused: %s',
    (query) => {
      expect(refusal(query)).toBe('class_id must be one class id');
    },
  );

  test.each(['from=2026-12-14&class_id=class-1', 'from=&class_id=', 'class_id=x&from=bad'])(
    'from and class_id together are refused: %s',
    (query) => {
      expect(refusal(query)).toBe('Ask for from or class_id, not both');
    },
  );
});

describe('listSchedulerStore scope', () => {
  test('a whole read binds only the organization, on all four reads', async () => {
    mockQuery.mockResolvedValue([]);
    await listSchedulerStore('org-1');
    expect(mockQuery).toHaveBeenCalledTimes(4);
    for (const [sql, params] of mockQuery.mock.calls) {
      expect(params).toEqual(['org-1']);
      expect(sql).not.toContain('$2');
    }
  });

  test('a from read narrows classes, registrations and marks, and leaves coaching requests whole', async () => {
    mockQuery.mockResolvedValue([]);
    await listSchedulerStore('org-1', { kind: 'from', fromInstant: '2026-12-14T05:00:00.000Z' });
    const [classes, registrations, requests, attendance] = mockQuery.mock.calls;
    expect(classes[0]).toContain('and c.end_at > $2::timestamptz');
    expect(classes[1]).toEqual(['org-1', '2026-12-14T05:00:00.000Z']);
    for (const call of [registrations, attendance]) {
      expect(call[0]).toContain('k.end_at > $2::timestamptz');
      expect(call[1]).toEqual(['org-1', '2026-12-14T05:00:00.000Z']);
    }
    expect(requests[0]).not.toContain('$2');
    expect(requests[1]).toEqual(['org-1']);
  });

  test('a class read narrows all four to that class', async () => {
    mockQuery.mockResolvedValue([]);
    await listSchedulerStore('org-1', { kind: 'class', classId: 'class-9' });
    for (const [sql, params] of mockQuery.mock.calls) {
      expect(sql).toMatch(/\b[ck]\.class_id = \$2/);
      expect(params).toEqual(['org-1', 'class-9']);
    }
  });
});
