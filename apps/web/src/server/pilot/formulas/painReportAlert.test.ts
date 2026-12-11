import { query, withTransaction } from '../db';
import { filePainNoteEscalation, painNoteVerdict } from '../painReportNotes';
import { emitShadowEvent } from '../shadowEvents';
import { flagNearMiss } from '../shadowNearMisses';
import { deterministicKey } from './identity';
import {
  PAIN_REPORT_ALERT_WINDOW_DAYS,
  alertCoachToPainReport,
  classifyPainReporter,
  isPainReport,
  listAthletesWithRecentPainReports,
  listPainReportsForAthletes,
  PainReportAlertIncompleteError,
} from './painReportAlert';

jest.mock('../shadowNearMisses', () => ({ flagNearMiss: jest.fn() }));
jest.mock('../shadowEvents', () => ({ emitShadowEvent: jest.fn() }));
jest.mock('../db', () => ({ query: jest.fn(), withTransaction: jest.fn() }));
// The note's scan is the real one; its reads, its store and its escalation are not.
jest.mock('../painReportNotes', () => {
  const actual = jest.requireActual('../painReportNotes');
  return {
    ...actual,
    painNoteVerdictFor: jest.fn(async (note: string) => actual.painNoteVerdict(note)),
    storePainNote: jest.fn(),
    filePainNoteEscalation: jest.fn(),
  };
});

const mockFlagNearMiss = jest.mocked(flagNearMiss);
const mockEmitShadowEvent = jest.mocked(emitShadowEvent);
const mockQuery = jest.mocked(query);
const mockWithTransaction = jest.mocked(withTransaction);
const mockFileNoteEscalation = jest.mocked(filePainNoteEscalation);

function alertInput(overrides: Record<string, unknown> = {}) {
  return {
    organizationId: 'org-1',
    athleteId: 'athlete-1',
    kind: 'pain_report',
    value: 5,
    dimensions: { location: 'Lower back', painType: 'Sharp' },
    actorAccountId: 'account-1',
    actorRole: 'athlete',
    contextId: 'pain_1753900000000',
    observedAt: '2026-07-31T10:00:00.000Z',
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  // Like the real writer's created path: withinTransaction (the note and the
  // shadow event, OBS-1) runs inside it with the stored row.
  mockFlagNearMiss.mockImplementation(async (input) => {
    const row = {
      near_miss_id: 'near-miss-1',
      organization_id: 'org-1',
      athlete_id: 'athlete-1',
      decision_id: null,
      description: 'recorded',
      severity: 'high',
      detected_by: 'system',
      detected_by_account_id: 'account-1',
      metadata: {},
      created_at: '2026-07-31T10:00:00.000Z',
    };
    await input.withinTransaction?.({ query: jest.fn().mockResolvedValue({ rows: [] }) } as never, row as never);
    return row as never;
  });
  mockEmitShadowEvent.mockResolvedValue(undefined);
});

describe('isPainReport', () => {
  test('a reported severity is a pain report', () => {
    expect(isPainReport('pain_report', 1)).toBe(true);
  });

  test('no pain and no reading are not pain reports', () => {
    expect(isPainReport('pain_report', 0)).toBe(false);
    expect(isPainReport('pain_report', null)).toBe(false);
  });

  test('another observation kind is not a pain report', () => {
    expect(isPainReport('session_rpe', 9)).toBe(false);
  });
});

describe('alertCoachToPainReport', () => {
  test('writes both coach-visible records for a reported pain', async () => {
    const outcome = await alertCoachToPainReport(alertInput());

    expect(outcome).toEqual({ raised: true, severity: 'high' });
    expect(mockFlagNearMiss).toHaveBeenCalledTimes(1);
    expect(mockEmitShadowEvent).toHaveBeenCalledTimes(1);

    const nearMiss = mockFlagNearMiss.mock.calls[0][0];
    expect(nearMiss.description).toContain('Lower back');
    expect(nearMiss.description).toContain('5/10');
    expect(nearMiss.metadata).toEqual(expect.objectContaining({
      trigger: 'athlete_pain_report',
      severity_1_10: 5,
    }));
    // The review state a coach reads off the feed is derived from this name.
    expect(mockEmitShadowEvent.mock.calls[0][0].eventName).toContain('PENDING');
  });

  // A pain report never sorts below the routine end of the queue.
  test.each([
    [1, 'moderate'],
    [3, 'moderate'],
    [4, 'high'],
    [6, 'high'],
    [7, 'critical'],
    [10, 'critical'],
  ])('severity %i is banded as %s', async (value, severity) => {
    const outcome = await alertCoachToPainReport(alertInput({ value }));
    expect(outcome.severity).toBe(severity);
  });

  test('raises nothing for an observation that is not a pain report', async () => {
    const outcome = await alertCoachToPainReport(alertInput({ kind: 'session_rpe', value: 9 }));

    expect(outcome).toEqual({ raised: false });
    expect(mockFlagNearMiss).not.toHaveBeenCalled();
    expect(mockEmitShadowEvent).not.toHaveBeenCalled();
  });

  test('surfaces a failure to record rather than reporting success', async () => {
    mockFlagNearMiss.mockRejectedValueOnce(new Error('near miss store unavailable'));

    await expect(alertCoachToPainReport(alertInput())).rejects.toThrow('near miss store unavailable');
    expect(mockEmitShadowEvent).not.toHaveBeenCalled();
  });
});

function painReportRow(overrides: Record<string, unknown> = {}) {
  return {
    near_miss_id: 'nm-1',
    athlete_id: 'athlete-1',
    athlete_name: 'Rosa Delgado',
    severity: 'high',
    metadata: {
      trigger: 'athlete_pain_report',
      severity_1_10: 5,
      location: 'Lower back',
      pain_type: 'Sharp',
      observed_at: '2026-07-31T10:00:00.000Z',
    },
    created_at: new Date('2026-07-31T10:00:02.000Z'),
    ...overrides,
  };
}

describe('listAthletesWithRecentPainReports', () => {
  test('asks only for athlete identifiers, scoped to the organization and the alert window', async () => {
    mockQuery.mockResolvedValueOnce([{ athlete_id: 'athlete-1' }, { athlete_id: 'athlete-2' }]);

    const athleteIds = await listAthletesWithRecentPainReports('org-1');

    expect(athleteIds).toEqual(['athlete-1', 'athlete-2']);
    const [sql, params] = mockQuery.mock.calls[0];
    expect(String(sql)).toContain('select distinct athlete_id');
    expect(params).toEqual(['org-1', 'athlete_pain_report', PAIN_REPORT_ALERT_WINDOW_DAYS]);
  });

  // The write path stamps this marker into metadata; a read that stopped
  // matching it would show the coach every hand-flagged near miss as a pain
  // report, and every real pain report as nothing at all.
  test('matches the same trigger marker the alert writes', async () => {
    await alertCoachToPainReport(alertInput());
    const written = mockFlagNearMiss.mock.calls[0][0].metadata as { trigger: string };

    mockQuery.mockResolvedValueOnce([]);
    await listAthletesWithRecentPainReports('org-1');

    expect(mockQuery.mock.calls[0][1]?.[1]).toBe(written.trigger);
  });
});

describe('listPainReportsForAthletes', () => {
  test('never queries for an empty athlete set', async () => {
    const page = await listPainReportsForAthletes('org-1', [], { limit: 25, viewerReadsAdminOnlyNotes: false });

    expect(page).toEqual({ reports: [], truncated: false });
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('names the athlete, the severity, the body location and both timestamps', async () => {
    mockQuery.mockResolvedValueOnce([painReportRow()]);

    const page = await listPainReportsForAthletes('org-1', ['athlete-1'], { limit: 25, viewerReadsAdminOnlyNotes: false });

    expect(page.truncated).toBe(false);
    expect(page.reports).toEqual([{
      nearMissId: 'nm-1',
      athleteId: 'athlete-1',
      athleteName: 'Rosa Delgado',
      severity: 'high',
      painScore: 5,
      location: 'Lower back',
      painType: 'Sharp',
      observedAt: '2026-07-31T10:00:00.000Z',
      recordedAt: '2026-07-31T10:00:02.000Z',
      // This fixture's metadata carries no reporter_role, which is what EVERY
      // pain report written before 2026-08-24 looks like: the near-miss table
      // has detected_by_account_id but no detected_by_role column, so the
      // reporter was never on the row. 'unknown' is the honest read. Silently
      // rewriting these as athlete reports is the thing this whole change
      // exists to stop.
      reporter: 'unknown',
      // DR-25: no note and nobody has reviewed it; a coach's read carries no noteAdminOnly key.
      note: null,
      reviewed: null,
    }]);
  });

  test('a historical row with no reporter_role reads as unknown, never as athlete', async () => {
    mockQuery.mockResolvedValueOnce([painReportRow()]);

    const page = await listPainReportsForAthletes('org-1', ['athlete-1'], { limit: 25, viewerReadsAdminOnlyNotes: false });

    expect(page.reports[0].reporter).toBe('unknown');
  });

  test.each([
    ['athlete', 'athlete'],
    ['coach', 'coach'],
    ['staff_admin', 'staff_admin'],
    ['volunteer', 'unknown'],
    ['', 'unknown'],
  ])('a stored reporter_role of %p reads back as %p', async (stored, expected) => {
    const row = painReportRow();
    mockQuery.mockResolvedValueOnce([{
      ...row,
      metadata: { ...(row.metadata as Record<string, unknown>), reporter_role: stored },
    }]);

    const page = await listPainReportsForAthletes('org-1', ['athlete-1'], { limit: 25, viewerReadsAdminOnlyNotes: false });

    // Read back through the same classifier that wrote it, so a value this
    // build does not recognise cannot reach a coach's screen as a raw string.
    expect(page.reports[0].reporter).toBe(expected);
  });

  // The description column carries the athlete id and the same facts in prose.
  // It is never selected: the coach's screen renders the structured fields, and
  // a minor's health information should not travel for a field nobody reads.
  test('does not carry the free-text description off the server', async () => {
    mockQuery.mockResolvedValueOnce([]);

    await listPainReportsForAthletes('org-1', ['athlete-1'], { limit: 25, viewerReadsAdminOnlyNotes: false });

    expect(String(mockQuery.mock.calls[0][0])).not.toContain('description');
  });

  test('bounds the read to the given athletes and orders critical reports first', async () => {
    mockQuery.mockResolvedValueOnce([]);

    await listPainReportsForAthletes('org-1', ['athlete-1', 'athlete-2'], { limit: 25, viewerReadsAdminOnlyNotes: false });

    const [sql, params] = mockQuery.mock.calls[0];
    expect(String(sql)).toContain("n.athlete_id = any($2::text[])");
    expect(String(sql)).toContain("when 'critical' then 0");
    expect(params?.[1]).toEqual(['athlete-1', 'athlete-2']);
  });

  // A coach reading a capped list as the whole set is the same false
  // reassurance as an empty list after a failed read, so one row beyond the
  // limit is read purely to answer the question.
  test('reports truncation instead of presenting a capped list as complete', async () => {
    mockQuery.mockResolvedValueOnce([
      painReportRow({ near_miss_id: 'nm-1' }),
      painReportRow({ near_miss_id: 'nm-2' }),
      painReportRow({ near_miss_id: 'nm-3' }),
    ]);

    const page = await listPainReportsForAthletes('org-1', ['athlete-1'], { limit: 2, viewerReadsAdminOnlyNotes: false });

    expect(mockQuery.mock.calls[0][1]?.[4]).toBe(3);
    expect(page.reports).toHaveLength(2);
    expect(page.truncated).toBe(true);
  });

  test('leaves a detail the athlete did not supply null rather than inventing one', async () => {
    mockQuery.mockResolvedValueOnce([painReportRow({
      athlete_name: null,
      metadata: { trigger: 'athlete_pain_report', severity_1_10: 8, location: null, pain_type: '   ' },
    })]);

    const page = await listPainReportsForAthletes('org-1', ['athlete-1'], { limit: 25, viewerReadsAdminOnlyNotes: false });

    expect(page.reports[0]).toEqual(expect.objectContaining({
      athleteName: null,
      location: null,
      painType: null,
      observedAt: null,
      painScore: 8,
    }));
  });
});

describe('reporter provenance', () => {
  /* THE DEFECT. POST /shadow/formulas/observations admits athlete, coach,
     organization_admin and admin for a pain_report, and every downstream
     sentence said the athlete had self-reported it. A coach writing down what
     they observed was rendered to the next coach as the child's own words --
     which changes what that coach does with it, on a medical-adjacent record
     about a minor. */

  test.each([
    ['athlete', 'athlete'],
    ['coach', 'coach'],
    ['organization_admin', 'staff_admin'],
    ['admin', 'staff_admin'],
  ])('%s classifies as %s', (actorRole, expected) => {
    expect(classifyPainReporter(actorRole)).toBe(expected);
  });

  test.each([null, undefined, '', 'volunteer', 'parent', 'platform_owner'])(
    'an unrecognised or missing role (%p) is unknown, never athlete',
    (actorRole) => {
      // The direction matters. An unknown reporter described as the athlete is
      // a fabricated attribution; an athlete report described as unknown is
      // merely less specific.
      expect(classifyPainReporter(actorRole as string)).toBe('unknown');
    },
  );

  test('only the athlete branch claims a self-report', async () => {
    const claims: Record<string, boolean> = {};
    for (const role of ['athlete', 'coach', 'organization_admin', 'admin']) {
      mockFlagNearMiss.mockClear();
      mockEmitShadowEvent.mockClear();
      await alertCoachToPainReport({ ...alertInput(), actorRole: role });
      const description = mockFlagNearMiss.mock.calls[0][0].description as string;
      // The negative lookbehind is load-bearing. A plain
      // /self-reported by the athlete/ also matches inside "NOT self-reported
      // by the athlete" -- the exact sentence the staff branches carry -- so
      // the naive assertion reported every role as claiming a self-report and
      // would have passed just as happily against the unfixed code.
      claims[role] = /(?<!not )self-reported by the athlete/i.test(description);
    }

    expect(claims).toEqual({
      athlete: true,
      coach: false,
      organization_admin: false,
      admin: false,
    });
  });

  test.each(['coach', 'organization_admin', 'admin'])(
    'a %s-entered report says it is not a medical assessment',
    async (role) => {
      await alertCoachToPainReport({ ...alertInput(), actorRole: role });

      const description = mockFlagNearMiss.mock.calls[0][0].description as string;
      expect(description).toMatch(/not self-reported by the athlete/i);
      expect(description).toMatch(/not a medical assessment/i);
    },
  );

  test('reporter_role is persisted on the near miss and on the event', async () => {
    // Without this the classification cannot be read back: the near-miss table
    // has detected_by_account_id but NO detected_by_role column, so the
    // detectedByRole argument reaches only the audit event and the escalation.
    await alertCoachToPainReport({ ...alertInput(), actorRole: 'coach' });

    expect(mockFlagNearMiss.mock.calls[0][0].metadata).toMatchObject({
      trigger: 'athlete_pain_report',
      reporter_role: 'coach',
    });
    expect(mockEmitShadowEvent.mock.calls[0][0].payload).toMatchObject({
      reporter_role: 'coach',
    });
  });

  test('the persisted trigger and event name are unchanged', async () => {
    // Existing rows depend on both. Renaming either for wording orphans every
    // report already in the database from the coach's alert.
    await alertCoachToPainReport({ ...alertInput(), actorRole: 'coach' });

    expect(mockFlagNearMiss.mock.calls[0][0].metadata).toMatchObject({
      trigger: 'athlete_pain_report',
    });
    expect(mockEmitShadowEvent.mock.calls[0][0].eventName)
      .toBe('SHADOW_ATHLETE_PAIN_REPORT_PENDING_REVIEW');
  });

  test('severity banding is untouched by provenance', async () => {
    for (const role of ['athlete', 'coach', 'admin']) {
      mockFlagNearMiss.mockClear();
      mockEmitShadowEvent.mockClear();
      const outcome = await alertCoachToPainReport({
        ...alertInput(), value: 8, actorRole: role,
      });
      expect(outcome).toEqual({ raised: true, severity: 'critical' });
    }
  });

  test('a staff-entered report still raises the coach alert', async () => {
    // The point is not to suppress staff reports. It is to stop describing
    // them as something they are not.
    const outcome = await alertCoachToPainReport({ ...alertInput(), actorRole: 'admin' });

    expect(outcome.raised).toBe(true);
    expect(mockFlagNearMiss).toHaveBeenCalledTimes(1);
    expect(mockEmitShadowEvent).toHaveBeenCalledTimes(1);
  });
});

/**
 * OBS-1 PR a (REVIEW-3P 19A-F1, 19A-F2, and Overwatch's condition on the
 * note escalation). The lock itself is proved against PostgreSQL in
 * painReportRoundTrip.pg.test.ts; these pin what this module asks of it.
 */
describe('OBS-1: one alert per pain report', () => {
  // A disclosure that names no one at the gym (painReportNotes.pg.test.ts).
  const DISCLOSING_NOTE = 'My dad hits me';
  const storedRow = {
    near_miss_id: 'near-miss-1',
    organization_id: 'org-1',
    athlete_id: 'athlete-1',
    decision_id: null,
    description: 'recorded',
    severity: 'high' as const,
    detected_by: 'system' as const,
    detected_by_account_id: 'account-1',
    metadata: {},
    created_at: '2026-07-31T10:00:00.000Z',
  };
  let errorLog: jest.SpyInstance;

  /** The check-and-file transaction: lock taken or not, escalation found or not. */
  function escalationCheck(locked: boolean, alreadyFiled: boolean) {
    const clientQuery = jest.fn<Promise<{ rows: unknown[] }>, [string, unknown[]?]>(async (text) => (/pg_try_advisory_xact_lock/.test(text)
      ? { rows: [{ locked }] }
      : { rows: alreadyFiled ? [{ '?column?': 1 }] : [] }));
    mockWithTransaction.mockImplementation(async (callback) => callback({ query: clientQuery } as never));
    return clientQuery;
  }

  /** A client answering the report's lock, savepoint and event look; `eventWritten` says whether the event is there. */
  function completionClient(eventWritten: boolean) {
    return {
      query: jest.fn<Promise<{ rows: unknown[] }>, [string, unknown[]?]>(async (text) => (
        /from pilot\.shadow_events/.test(text) && eventWritten ? { rows: [{ '?column?': 1 }] } : { rows: [] })),
    };
  }

  /**
   * A retry: inside the insert's transaction the look finds the stored near
   * miss (near-miss-1), so the hook throws and the insert of near-miss-2 is
   * rolled back, as withTransaction does. The earlier report's event is then
   * completed on its own transaction; `eventWritten` says whether it is
   * already there.
   */
  function storedNearMiss(
    stored: { athlete_note: string | null; athlete_note_admin_only: boolean },
    eventWritten = true,
  ) {
    const insertClient = {
      query: jest.fn<Promise<{ rows: unknown[] }>, [string, unknown[]?]>(async (text) => (
        /from pilot\.shadow_near_misses/.test(text) ? { rows: [{ near_miss_id: 'near-miss-1', ...stored }] } : { rows: [] })),
    };
    mockFlagNearMiss.mockImplementation(async (input) => {
      await input.withinTransaction?.(insertClient as never, { ...storedRow, near_miss_id: 'near-miss-2' } as never);
      return { ...storedRow, near_miss_id: 'near-miss-2' } as never;
    });
    const completion = completionClient(eventWritten);
    mockWithTransaction.mockImplementation(async (callback) => callback(completion as never));
    return { insertClient, completion };
  }

  beforeEach(() => {
    mockWithTransaction.mockReset();
    mockFileNoteEscalation.mockReset();
    errorLog = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    errorLog.mockRestore();
  });

  test('the shadow event is written inside the near miss transaction, on its client, behind a savepoint', async () => {
    const transactionClient = { query: jest.fn().mockResolvedValue({ rows: [] }) };
    mockFlagNearMiss.mockImplementation(async (input) => {
      await input.withinTransaction?.(transactionClient as never, storedRow as never);
      return storedRow as never;
    });

    await alertCoachToPainReport({ ...alertInput(), requestKey: 'key-1' });

    expect(mockEmitShadowEvent).toHaveBeenCalledTimes(1);
    expect(mockEmitShadowEvent.mock.calls[0]![1]).toBe(transactionClient);
    // One key per near miss, so a different-note resend (its own near miss) gets its own event.
    expect(mockEmitShadowEvent.mock.calls[0]![0].payload).toMatchObject({
      alert_key: deterministicKey('pain-report-event', {
        dedupeKey: mockFlagNearMiss.mock.calls[0]![0].metadata!.dedupe_key,
        nearMissId: storedRow.near_miss_id,
      }),
    });
    // The report's lock, the look for an earlier send, then the event behind its savepoint.
    const texts = transactionClient.query.mock.calls.map(([text]) => text);
    expect(texts[0]).toMatch(/pg_advisory_xact_lock/);
    expect(texts[1]).toMatch(/from pilot\.shadow_near_misses/);
    expect(texts[2]).toBe('savepoint pain_report_event');
    expect(texts[texts.length - 1]).toBe('release savepoint pain_report_event');
  });

  test('19A-F2: a failed event insert is rolled back alone and answered as an alert the coach already has', async () => {
    const transactionClient = { query: jest.fn().mockResolvedValue({ rows: [] }) };
    mockFlagNearMiss.mockImplementation(async (input) => {
      await input.withinTransaction?.(transactionClient as never, storedRow as never);
      return storedRow as never;
    });
    mockEmitShadowEvent.mockRejectedValueOnce(new Error('event insert failed'));

    const failure = await alertCoachToPainReport({ ...alertInput(), requestKey: 'key-1' }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(PainReportAlertIncompleteError);
    expect((failure as PainReportAlertIncompleteError).severity).toBe('high');
    expect(((failure as PainReportAlertIncompleteError).cause as Error).message).toBe('event insert failed');
    expect(transactionClient.query.mock.calls.map(([text]) => text)).toContain('rollback to savepoint pain_report_event');
  });

  test('a retry writes the event its first send left out, and only then', async () => {
    storedNearMiss({ athlete_note: null, athlete_note_admin_only: false }, false);
    await alertCoachToPainReport({ ...alertInput(), requestKey: 'key-1' });
    expect(mockEmitShadowEvent).toHaveBeenCalledTimes(1);

    mockEmitShadowEvent.mockClear();
    storedNearMiss({ athlete_note: null, athlete_note_admin_only: false }, true);
    await alertCoachToPainReport({ ...alertInput(), requestKey: 'key-1' });
    expect(mockEmitShadowEvent).not.toHaveBeenCalled();
  });

  test('the dedupe key is the same for the same report, differs for another, and is not moved by the note', async () => {
    const keyFor = async (overrides: Record<string, unknown>) => {
      mockFlagNearMiss.mockClear();
      await alertCoachToPainReport({ ...alertInput(), requestKey: 'key-1', ...overrides });
      return mockFlagNearMiss.mock.calls[0]![0].metadata!.dedupe_key;
    };
    const base = await keyFor({});

    expect(base).toMatch(/^pain-report-alert_[0-9a-f]{64}$/);
    expect(await keyFor({})).toBe(base);
    expect(await keyFor({ note: 'clicks when I squat' })).toBe(base);
    for (const different of [
      { requestKey: 'key-2' },
      { value: 6 },
      { actorAccountId: 'account-2' },
      { athleteId: 'athlete-2' },
      { organizationId: 'org-2' },
      { contextId: 'pain_2' },
      { observedAt: '2026-07-31T10:00:01.000Z' },
      { dimensions: { location: 'Knee', painType: 'Sharp' } },
    ]) {
      expect([different, await keyFor(different)]).not.toEqual([different, base]);
    }
  });

  test('a retry that finds the alert already raised rolls its insert back, answers raised, and writes no event', async () => {
    const { insertClient, completion } = storedNearMiss({ athlete_note: null, athlete_note_admin_only: false });

    const outcome = await alertCoachToPainReport({ ...alertInput(), requestKey: 'key-1' });

    expect(outcome).toEqual({ raised: true, severity: 'high' });
    // Inside the insert: the report's lock, then the look, excluding the row just inserted.
    const inserted = insertClient.query.mock.calls.map(([text]) => text);
    expect(inserted[0]).toMatch(/pg_advisory_xact_lock\(hashtextextended\('pilot\.pain_report_alert\|'/);
    expect(insertClient.query.mock.calls[1]![1]).toEqual([
      'org-1', 'athlete-1', mockFlagNearMiss.mock.calls[0]![0].metadata!.dedupe_key, 'near-miss-2',
    ]);
    // Nothing more inside the rolled-back insert: no note, no event.
    expect(inserted).toHaveLength(2);
    // The completion transaction takes the same lock and finds the event already there.
    expect(completion.query.mock.calls[0]![0]).toMatch(/pg_advisory_xact_lock\(hashtextextended\('pilot\.pain_report_alert\|'/);
    expect(mockEmitShadowEvent).not.toHaveBeenCalled();
    expect(mockFileNoteEscalation).not.toHaveBeenCalled();
  });

  test('if completing the earlier send fails, the answer is still that the coach has the report', async () => {
    storedNearMiss({ athlete_note: null, athlete_note_admin_only: false });
    mockWithTransaction.mockRejectedValue(new Error('pool unavailable'));

    const failure = await alertCoachToPainReport({ ...alertInput(), requestKey: 'key-1' }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(PainReportAlertIncompleteError);
    expect(((failure as PainReportAlertIncompleteError).cause as Error).message).toBe('pool unavailable');
  });

  test('a stored near miss with another note is not this report: the new one is kept, with its note and event', async () => {
    const insertClient = {
      query: jest.fn<Promise<{ rows: unknown[] }>, [string, unknown[]?]>(async (text) => (/from pilot\.shadow_near_misses/.test(text)
        ? { rows: [{ near_miss_id: 'near-miss-0', athlete_note: 'clicks when I squat', athlete_note_admin_only: false }] }
        : { rows: [] })),
    };
    mockFlagNearMiss.mockImplementation(async (input) => {
      await input.withinTransaction?.(insertClient as never, storedRow as never);
      return storedRow as never;
    });

    const outcome = await alertCoachToPainReport({ ...alertInput(), requestKey: 'key-1', note: 'swells after running' });

    expect(outcome).toEqual({ raised: true, severity: 'high' });
    expect(mockEmitShadowEvent).toHaveBeenCalledTimes(1);
    expect(mockEmitShadowEvent.mock.calls[0]![1]).toBe(insertClient);
  });

  test('a first send with a disclosing note files its escalation once it has looked and found none', async () => {
    const clientQuery = escalationCheck(true, false);

    await alertCoachToPainReport({ ...alertInput(), requestKey: 'key-1', note: DISCLOSING_NOTE });

    expect(clientQuery.mock.calls[0]![1]).toEqual(['org-1', 'near-miss-1']);
    expect(clientQuery.mock.calls[1]![0]).toMatch(/metadata->>'channel' = 'pain_report_note'/);
    expect(mockFileNoteEscalation).toHaveBeenCalledTimes(1);
    expect(mockFileNoteEscalation).toHaveBeenCalledWith(
      { organizationId: 'org-1', athleteId: 'athlete-1', nearMissId: 'near-miss-1' },
      painNoteVerdict(DISCLOSING_NOTE),
    );
  });

  test('no second note escalation: one already filed, or another send holding the lock, files nothing', async () => {
    escalationCheck(true, true);
    await alertCoachToPainReport({ ...alertInput(), requestKey: 'key-1', note: DISCLOSING_NOTE });
    escalationCheck(false, false);
    await alertCoachToPainReport({ ...alertInput(), requestKey: 'key-1', note: DISCLOSING_NOTE });

    expect(mockFileNoteEscalation).not.toHaveBeenCalled();
  });

  test("Overwatch's condition: a retry whose near miss has a note but no escalation files it, routed as the stored note was", async () => {
    storedNearMiss({ athlete_note: DISCLOSING_NOTE, athlete_note_admin_only: true });
    escalationCheck(true, false);

    const outcome = await alertCoachToPainReport({ ...alertInput(), requestKey: 'key-1', note: DISCLOSING_NOTE });

    expect(outcome).toEqual({ raised: true, severity: 'high' });
    expect(mockFileNoteEscalation).toHaveBeenCalledTimes(1);
    expect(mockFileNoteEscalation.mock.calls[0]![1]).toEqual({
      adminOnly: true,
      disclosure: painNoteVerdict(DISCLOSING_NOTE).disclosure,
    });
  });

  test('if the look fails, a new near miss files anyway and a retry does not (never a second one)', async () => {
    mockWithTransaction.mockRejectedValue(new Error('pool unavailable'));
    await alertCoachToPainReport({ ...alertInput(), requestKey: 'key-1', note: DISCLOSING_NOTE });
    expect(mockFileNoteEscalation).toHaveBeenCalledTimes(1);

    mockFileNoteEscalation.mockClear();
    storedNearMiss({ athlete_note: DISCLOSING_NOTE, athlete_note_admin_only: false });
    // The completion transaction works; the escalation check after it fails.
    mockWithTransaction
      .mockReset()
      .mockImplementationOnce(async (callback) => callback(completionClient(true) as never))
      .mockRejectedValueOnce(new Error('pool unavailable'));
    await alertCoachToPainReport({ ...alertInput(), requestKey: 'key-1', note: DISCLOSING_NOTE });
    expect(mockFileNoteEscalation).not.toHaveBeenCalled();
    expect(errorLog).toHaveBeenCalledWith('[pain-report-note] escalation check failed', expect.objectContaining({
      nearMissId: 'near-miss-1',
      filedAnyway: false,
    }));
  });

  test('a failure after the filing was tried (the commit) files no second one (second reviewer, finding 3)', async () => {
    const clientQuery = escalationCheck(true, false);
    mockWithTransaction.mockImplementation(async (callback) => {
      await callback({ query: clientQuery } as never);
      throw new Error('commit failed');
    });

    await alertCoachToPainReport({ ...alertInput(), requestKey: 'key-1', note: DISCLOSING_NOTE });

    expect(mockFileNoteEscalation).toHaveBeenCalledTimes(1);
    expect(errorLog).toHaveBeenCalledWith('[pain-report-note] escalation check failed', expect.objectContaining({
      filedAnyway: false,
    }));
  });

  test('note escalation filings run one at a time, so they never hold the pool waiting on each other (second reviewer, finding 3)', async () => {
    const clientQuery = escalationCheck(true, false);
    let inside = 0;
    let most = 0;
    mockWithTransaction.mockImplementation(async (callback) => {
      inside += 1;
      most = Math.max(most, inside);
      try {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return await callback({ query: clientQuery } as never);
      } finally {
        inside -= 1;
      }
    });

    await Promise.all([1, 2, 3, 4].map(() => alertCoachToPainReport({ ...alertInput(), requestKey: 'key-1', note: DISCLOSING_NOTE })));

    expect(mockWithTransaction).toHaveBeenCalledTimes(4);
    expect(most).toBe(1);
  });

  test('a note that discloses nothing opens no escalation check at all', async () => {
    await alertCoachToPainReport({ ...alertInput(), requestKey: 'key-1', note: 'clicks when I squat' });

    expect(mockWithTransaction).not.toHaveBeenCalled();
    expect(mockFileNoteEscalation).not.toHaveBeenCalled();
  });
});
