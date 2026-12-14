jest.mock('./db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
  withTransaction: jest.fn(),
}));

import { query, queryOne, withTransaction } from './db';
import {
  CAPTURE_TRAINING_CONTEXTS,
  TRAINING_CONTEXTS,
  advanceShownTake,
  advanceTake,
  closeRecordingSession,
  createRecordingSession,
  findMyOpenSession,
  findOpenSessionByJoinCode,
  forgetSessionJoin,
  generateJoinCode,
  isCaptureTrainingContext,
  listTakeFiles,
  normalizeJoinCode,
  recordSessionJoin,
} from './captureSessions';

const mockQuery = jest.mocked(query);
const mockQueryOne = jest.mocked(queryOne);
const mockWithTransaction = jest.mocked(withTransaction);

const mockClient = { query: jest.fn() };

beforeEach(() => {
  jest.clearAllMocks();
  mockWithTransaction.mockImplementation(((fn: (c: unknown) => unknown) => fn(mockClient)) as never);
});

function sessionRow(overrides: Record<string, unknown> = {}) {
  return {
    recording_session_id: 'rs-1',
    organization_id: 'org-a',
    created_by_account_id: 'acct-coach',
    training_context: 'heavy_bag',
    join_code: 'H7K2QP',
    state: 'open',
    created_at: '2026-09-23T10:00:00Z',
    ...overrides,
  };
}

function takeRow(overrides: Record<string, unknown> = {}) {
  return {
    capture_take_id: 'take-1',
    recording_session_id: 'rs-1',
    take_number: 1,
    state: 'open',
    created_at: '2026-09-23T10:00:00Z',
    ...overrides,
  };
}

describe('the join code', () => {
  /*
   * The alphabet is the one activation codes use, and for the same reason:
   * this gets read aloud across a gym or off one phone onto another. I, L, O
   * and U are absent because I/1, L/1 and O/0 are routinely mis-transcribed
   * and U turns accidental codes into unfortunate words.
   */
  test('never contains a glyph people reliably mistype', () => {
    for (let i = 0; i < 200; i += 1) {
      expect(generateJoinCode()).not.toMatch(/[ILOU]/);
    }
  });

  test('is six characters, which is a length someone can read across a room', () => {
    expect(generateJoinCode()).toHaveLength(6);
  });

  test('is not the same code twice in a row', () => {
    const codes = new Set(Array.from({ length: 50 }, () => generateJoinCode()));
    expect(codes.size).toBeGreaterThan(40);
  });

  /*
   * Folding the confusables is SAFE HERE FOR AN EXTRA REASON, and the reason
   * matters: widening what a code matches cannot widen access, because the
   * code grants no access. It only says which session. A reader who assumes
   * this is like activation.ts -- where the code IS the credential -- would
   * find this alarming; it is the opposite case.
   */
  test.each([
    ['h7k2qp', 'H7K2QP'],
    ['H7K2QP', 'H7K2QP'],
    [' h7k2-qp ', 'H7K2QP'],
    ['HIK2QP', 'H1K2QP'],
    ['HOK2QP', 'H0K2QP'],
    ['HLK2QP', 'H1K2QP'],
    ['HUK2QP', 'HVK2QP'],
  ])('normalizes %s to %s', (raw, expected) => {
    expect(normalizeJoinCode(raw)).toBe(expected);
  });
});

describe('creating a recording session', () => {
  test('opens the session and its first take together', async () => {
    mockClient.query
      .mockResolvedValueOnce({ rows: [sessionRow()] })
      .mockResolvedValueOnce({ rows: [takeRow()] });

    const result = await createRecordingSession({
      organizationId: 'org-a',
      createdByAccountId: 'acct-coach',
      trainingContext: 'heavy_bag',
    });

    expect(result.session.joinCode).toBe('H7K2QP');
    expect(result.take.takeNumber).toBe(1);
    // A session with no take would leave a device with nothing to record
    // against, so both are written in the same transaction.
    expect(mockWithTransaction).toHaveBeenCalledTimes(1);
  });

  /*
   * A code collision is RETRIED, not pre-checked. A select-then-insert would
   * be a race: two coaches starting sessions in the same second can both read
   * a code as free. The partial unique index is the arbiter, so the insert
   * simply asks it -- `on conflict do nothing` returns no row -- and another
   * code is tried.
   */
  test('tries another code when the database says that one is taken', async () => {
    mockClient.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [sessionRow({ join_code: 'ZZ99XY' })] })
      .mockResolvedValueOnce({ rows: [takeRow()] });

    const result = await createRecordingSession({
      organizationId: 'org-a',
      createdByAccountId: 'acct-coach',
      trainingContext: 'sparring',
    });

    expect(result.session.joinCode).toBe('ZZ99XY');
  });

  test('gives up rather than looping forever when no code can be allocated', async () => {
    mockClient.query.mockResolvedValue({ rows: [] });

    await expect(
      createRecordingSession({
        organizationId: 'org-a',
        createdByAccountId: 'acct-coach',
        trainingContext: 'other',
      }),
    ).rejects.toThrow(/could not allocate a join code/);
  });
});

describe('finding a session by its code', () => {
  test('is scoped to the caller organization and to open sessions only', async () => {
    mockQueryOne.mockResolvedValueOnce(sessionRow());

    await findOpenSessionByJoinCode('org-a', 'h7k2qp');

    const [sql, params] = mockQueryOne.mock.calls[0];
    // Both predicates are load-bearing: without the organization a code read
    // aloud in one gym would reach another's session, and without the state a
    // finished session could still be joined.
    expect(String(sql)).toContain('organization_id = $1');
    expect(String(sql)).toContain("state = 'open'");
    // The typed code is normalized before it reaches the query.
    expect(params).toEqual(['org-a', 'H7K2QP']);
  });

  test('a code that matches nothing is null, not an error', async () => {
    mockQueryOne.mockResolvedValueOnce(null);
    await expect(findOpenSessionByJoinCode('org-a', 'NOPE12')).resolves.toBeNull();
  });
});

describe('finding the caller own open session', () => {
  test('is scoped to the organization and to a session the caller started OR joined, open only, newest first', async () => {
    mockQueryOne.mockResolvedValueOnce(sessionRow());

    const found = await findMyOpenSession('org-a', 'acct-coach');

    expect(mockQueryOne).toHaveBeenCalledTimes(1);
    const [sql, params] = mockQueryOne.mock.calls[0];
    const text = String(sql).replace(/\s+/g, ' ');
    // Each predicate is load-bearing: without the account a coach's phone would
    // be handed whichever session in the gym was newest, and without the state
    // a finished session would come back to life on reload.
    expect(text).toContain("where rs.organization_id = $1 and rs.state = 'open'");
    expect(text).toContain('rs.created_by_account_id = $2 or j.account_id is not null');
    // The join row is matched on the caller's own account and the session's
    // own organization, so another coach's join or another gym's row never counts.
    expect(text).toContain('j.organization_id = rs.organization_id and j.recording_session_id = rs.recording_session_id and j.account_id = $2');
    expect(text).toContain('order by greatest( case when rs.created_by_account_id = $2 then rs.created_at end, j.joined_at ) desc');
    expect(text).toMatch(/limit 1$/);
    expect(params).toEqual(['org-a', 'acct-coach']);
    expect(found?.joinCode).toBe('H7K2QP');
  });

  test('having none open is null, not an error', async () => {
    mockQueryOne.mockResolvedValueOnce(null);
    await expect(findMyOpenSession('org-a', 'acct-coach')).resolves.toBeNull();
  });

  test('before the joins migration (42P01) it falls back to the started-only read, as before', async () => {
    mockQueryOne
      .mockRejectedValueOnce(Object.assign(new Error('relation does not exist'), { code: '42P01' }))
      .mockResolvedValueOnce(sessionRow({ recording_session_id: 'rs-mine' }));

    const found = await findMyOpenSession('org-a', 'acct-coach');

    expect(mockQueryOne).toHaveBeenCalledTimes(2);
    const [sql, params] = mockQueryOne.mock.calls[1];
    const text = String(sql).replace(/\s+/g, ' ');
    expect(text).toContain("where rs.organization_id = $1 and rs.created_by_account_id = $2 and rs.state = 'open'");
    expect(text).not.toContain('recording_session_joins');
    expect(text).toMatch(/order by rs.created_at desc limit 1$/);
    expect(params).toEqual(['org-a', 'acct-coach']);
    expect(found?.recordingSessionId).toBe('rs-mine');
  });

  test('any other database error is not swallowed', async () => {
    mockQueryOne.mockRejectedValueOnce(Object.assign(new Error('boom'), { code: '57014' }));
    await expect(findMyOpenSession('org-a', 'acct-coach')).rejects.toThrow('boom');
    expect(mockQueryOne).toHaveBeenCalledTimes(1);
  });
});

describe('remembering a join (VIDSTATE-1, 11E-F3)', () => {
  test('upserts the caller\'s join of that session in that organization, refreshing the time on a re-join', async () => {
    mockQuery.mockResolvedValueOnce([] as never);

    await expect(recordSessionJoin({ organizationId: 'org-a', recordingSessionId: 'rs-1', accountId: 'acct-2' }))
      .resolves.toBe(true);

    const [sql, params] = mockQuery.mock.calls[0];
    const text = String(sql).replace(/\s+/g, ' ');
    expect(text).toContain('insert into pilot.recording_session_joins (organization_id, recording_session_id, account_id) values ($1, $2, $3)');
    expect(text).toContain('on conflict (recording_session_id, account_id) do update set joined_at = now()');
    expect(params).toEqual(['org-a', 'rs-1', 'acct-2']);
  });

  test('before the migration (42P01) the write is skipped silently; it never throws', async () => {
    mockQuery.mockRejectedValueOnce(Object.assign(new Error('relation does not exist'), { code: '42P01' }));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(recordSessionJoin({ organizationId: 'org-a', recordingSessionId: 'rs-1', accountId: 'acct-2' }))
      .resolves.toBe(false);

    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  test.each(['23503', undefined])('any other failed write (%s) is skipped and logged by its code only; it never throws', async (code) => {
    mockQuery.mockRejectedValueOnce(Object.assign(new Error('secret detail'), code ? { code } : {}));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(recordSessionJoin({ organizationId: 'org-a', recordingSessionId: 'rs-1', accountId: 'acct-2' }))
      .resolves.toBe(false);

    expect(warn).toHaveBeenCalledWith('capture-session join not recorded', { code: code ?? null });
    warn.mockRestore();
  });
});

describe('forgetting a join: leave on this phone (VIDLIST-1 PR b, 31C-F1)', () => {
  test('deletes only the caller\'s own row of that session in that organization', async () => {
    mockQuery.mockResolvedValueOnce([] as never);

    await forgetSessionJoin({ organizationId: 'org-a', recordingSessionId: 'rs-1', accountId: 'acct-2' });

    expect(mockQuery).toHaveBeenCalledTimes(1);
    const [sql, params] = mockQuery.mock.calls[0];
    const text = String(sql).replace(/\s+/g, ' ').trim();
    expect(text).toBe(
      'delete from pilot.recording_session_joins where organization_id = $1 and recording_session_id = $2 and account_id = $3',
    );
    expect(params).toEqual(['org-a', 'rs-1', 'acct-2']);
  });

  test('before the migration (42P01) there is nothing to forget: it resolves', async () => {
    mockQuery.mockRejectedValueOnce(Object.assign(new Error('relation does not exist'), { code: '42P01' }));
    await expect(forgetSessionJoin({ organizationId: 'org-a', recordingSessionId: 'rs-1', accountId: 'acct-2' }))
      .resolves.toBeUndefined();
  });

  test.each(['40P01', undefined])('any other failure (%s) throws, so a leave that did not happen is never reported', async (code) => {
    mockQuery.mockRejectedValueOnce(Object.assign(new Error('down'), code ? { code } : {}));
    await expect(forgetSessionJoin({ organizationId: 'org-a', recordingSessionId: 'rs-1', accountId: 'acct-2' }))
      .rejects.toThrow('down');
  });
});

describe('advancing to the next take', () => {
  test('closes the open take and opens the next one in one transaction', async () => {
    mockClient.query
      .mockResolvedValueOnce({ rows: [{ state: 'open' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [takeRow({ capture_take_id: 'take-2', take_number: 2 })] });

    const take = await advanceTake({ organizationId: 'org-a', recordingSessionId: 'rs-1' });

    expect(take.takeNumber).toBe(2);
    // One transaction, because a gap with no open take is a window in which a
    // device that pressed record has nothing to attach its file to.
    expect(mockWithTransaction).toHaveBeenCalledTimes(1);
    const statements = mockClient.query.mock.calls.map(([sql]) => String(sql));
    expect(statements[0]).toContain('for update');
    expect(statements[1]).toContain("set state = 'closed'");
    expect(statements[2]).toContain('insert into pilot.capture_takes');
  });

  test('FILMCAP-1 11E-F5: the take the screen showed is still open, so it moves on', async () => {
    mockClient.query
      .mockResolvedValueOnce({ rows: [{ state: 'open' }] })
      .mockResolvedValueOnce({ rows: [takeRow({ capture_take_id: 'take-1', take_number: 1 })] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [takeRow({ capture_take_id: 'take-2', take_number: 2 })] });

    const result = await advanceShownTake({ organizationId: 'org-a', recordingSessionId: 'rs-1', shownTakeId: 'take-1' });

    expect(result).toEqual({ take: expect.objectContaining({ captureTakeId: 'take-2' }), movedOnElsewhere: false });
    const statements = mockClient.query.mock.calls.map(([sql]) => String(sql));
    // The open take is read under the session lock, after it.
    expect(statements[0]).toContain('for update');
    expect(statements[1]).toContain("state = 'open'");
    expect(statements[3]).toContain('insert into pilot.capture_takes');
  });

  test.each([
    ['the session had already moved on', 'take-1'],
    ['an id from another session', 'take-of-another-session'],
  ])('FILMCAP-1 11E-F5: %s changes nothing and answers with the open take', async (_case, shown) => {
    mockClient.query
      .mockResolvedValueOnce({ rows: [{ state: 'open' }] })
      .mockResolvedValueOnce({ rows: [takeRow({ capture_take_id: 'take-2', take_number: 2 })] });

    const result = await advanceShownTake({ organizationId: 'org-a', recordingSessionId: 'rs-1', shownTakeId: shown });

    expect(result).toEqual({ take: expect.objectContaining({ captureTakeId: 'take-2', takeNumber: 2 }), movedOnElsewhere: true });
    expect(mockClient.query).toHaveBeenCalledTimes(2);
    const statements = mockClient.query.mock.calls.map(([sql]) => String(sql));
    expect(statements.some((sql) => sql.includes('update pilot.capture_takes'))).toBe(false);
    expect(statements.some((sql) => sql.includes('insert into pilot.capture_takes'))).toBe(false);
  });

  test('a session that does not exist in this organization is not found', async () => {
    mockClient.query.mockResolvedValueOnce({ rows: [] });

    await expect(
      advanceTake({ organizationId: 'org-a', recordingSessionId: 'rs-other-gym' }),
    ).rejects.toThrow(/Not found/);
  });

  test('a closed session refuses a new take rather than silently reopening', async () => {
    mockClient.query.mockResolvedValueOnce({ rows: [{ state: 'closed' }] });

    await expect(
      advanceTake({ organizationId: 'org-a', recordingSessionId: 'rs-1' }),
    ).rejects.toThrow(/closed/);
  });
});

describe('closing a session', () => {
  /*
   * THE LOCK ORDERING IS THE WHOLE TEST. close did not take the session lock,
   * and the interleaving that allowed was real: close shuts the open take, an
   * advance already holding the session creates take N+1 as open, then close
   * marks the session closed. End state -- a CLOSED session with an OPEN take,
   * the exact contradiction the take table exists to prevent, with neither
   * statement wrong on its own.
   *
   * A mocked test cannot reproduce the interleaving. It CAN pin the property
   * that prevents it: both writers claim the same row before touching takes.
   */
  test('claims the session row before it touches any take', async () => {
    mockClient.query.mockResolvedValue({ rows: [] });

    await closeRecordingSession({ organizationId: 'org-a', recordingSessionId: 'rs-1' });

    const statements = mockClient.query.mock.calls.map(([sql]) => String(sql));
    expect(statements[0]).toContain('for update');
    expect(statements[0]).toContain('pilot.recording_sessions');
    expect(statements[1]).toContain('pilot.capture_takes');
  });

  test('locks the same row advancing does, so the two serialize against each other', async () => {
    mockClient.query.mockResolvedValue({ rows: [] });
    await closeRecordingSession({ organizationId: 'org-a', recordingSessionId: 'rs-1' });
    const closeLock = String(mockClient.query.mock.calls[0][0]);
    const closeParams = mockClient.query.mock.calls[0][1];

    jest.clearAllMocks();
    mockWithTransaction.mockImplementation(((fn: (c: unknown) => unknown) => fn(mockClient)) as never);
    mockClient.query
      .mockResolvedValueOnce({ rows: [{ state: 'open' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [takeRow()] });
    await advanceTake({ organizationId: 'org-a', recordingSessionId: 'rs-1' });
    const advanceLock = String(mockClient.query.mock.calls[0][0]);

    /*
     * The SQL text differs -- advance reads `state`, close reads a literal --
     * and that is fine. What must match is the ROW each one claims: same
     * table, same two predicate columns, same FOR UPDATE. Comparing the text
     * would fail on a harmless rewording while missing a changed predicate,
     * which is the wrong way round.
     */
    for (const lock of [closeLock, advanceLock]) {
      expect(lock).toContain('pilot.recording_sessions');
      expect(lock).toContain('organization_id = $1');
      expect(lock).toContain('recording_session_id = $2');
      expect(lock).toContain('for update');
    }
    expect(closeParams).toEqual(['org-a', 'rs-1']);
  });
});

describe('the files on a take', () => {
  test('are read for one take within one organization, oldest first', async () => {
    mockQuery.mockResolvedValueOnce([
      {
        video_session_id: 'vs-1',
        camera_view_id: 'view-1',
        camera_view: 'front',
        uploaded_by_account_id: 'acct-coach',
        status: 'quarantined',
        recorded_at: '2026-09-23T10:01:00Z',
        created_at: '2026-09-23T10:02:00Z',
      },
    ]);

    const files = await listTakeFiles('org-a', 'take-1');

    expect(files).toEqual([
      expect.objectContaining({ videoSessionId: 'vs-1', cameraView: 'front', cameraViewId: 'view-1' }),
    ]);
    const [sql, params] = mockQuery.mock.calls[0];
    expect(String(sql)).toContain('organization_id = $1');
    expect(String(sql)).toContain('capture_take_id = $2');
    expect(String(sql)).toContain('order by created_at asc');
    expect(params).toEqual(['org-a', 'take-1']);
  });
});

describe('what capture may film (OD-2026-11-21-004, TS-Q1 A)', () => {
  test('shadowboxing, heavy bag, mitts and sparring; never "other"', () => {
    expect([...CAPTURE_TRAINING_CONTEXTS]).toEqual(['shadowboxing', 'heavy_bag', 'mitts', 'sparring']);
    expect(isCaptureTrainingContext('mitts')).toBe(true);
    expect(isCaptureTrainingContext('sparring')).toBe(true);
    expect(isCaptureTrainingContext('other')).toBe(false);
    expect(isCaptureTrainingContext('')).toBe(false);
  });

  test('every capture context is one the database accepts', () => {
    for (const context of CAPTURE_TRAINING_CONTEXTS) {
      expect(TRAINING_CONTEXTS as readonly string[]).toContain(context);
    }
  });
});
