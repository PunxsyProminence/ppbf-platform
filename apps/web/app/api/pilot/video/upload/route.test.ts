import { NextRequest } from 'next/server';

import { POST } from './route';
import { rowIdFor } from '@/src/server/pilot/uploadRowId';
import { query, queryOne, withPoolClient, withTransaction } from '@/src/server/pilot/db';
import { requirePrincipal } from '@/src/server/pilot/http';
import { deletePilotVideoFile, uploadPilotVideoFile } from '@/src/server/pilot/blob';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { ConflictError } from '@/src/server/pilot/errors';
import { emitShadowEvent } from '@/src/server/pilot/shadowEvents';
import { writeShadowTelemetryEvent } from '@/src/server/pilot/shadowTelemetry';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
  withTransaction: jest.fn(),
  withPoolClient: jest.fn(),
}));

/*
 * TS-ANON-01. Teaching uploads resolve their subject server-side from the
 * capture session and re-check consent before the footage is accepted.
 * Doubled here so these tests exercise the route's rules; the resolver and
 * the consent gate each have their own suites.
 */

jest.mock('@/src/server/pilot/blob', () => ({
  uploadPilotVideoFile: jest.fn().mockResolvedValue(undefined),
  deletePilotVideoFile: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/src/server/pilot/shadowEvents', () => ({
  emitShadowEvent: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/src/server/pilot/shadowTelemetry', () => ({
  writeShadowTelemetryEvent: jest.fn().mockResolvedValue(undefined),
}));

// Only the enforcer is mocked; the pure resolver and message helper stay REAL so
// the route applies the same limits it ships with.
jest.mock('@/src/server/pilot/shadowRateLimit', () => {
  const actual = jest.requireActual('@/src/server/pilot/shadowRateLimit');
  return { ...actual, enforceShadowRateLimit: jest.fn().mockResolvedValue(undefined) };
});

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockQuery = query as jest.Mock;
const mockQueryOne = queryOne as jest.Mock;

/*
 * WRONGREC-1 PR c: a take-backed row goes in on a transaction that locks the
 * session and reads the take's state again. The lock and the state read are
 * answered here (the take still open unless a test says otherwise); every
 * other statement on that transaction, the insert included, still reaches
 * `query`, so the tests above read the insert where they always did.
 */
let takeStateAtInsert: string | null = 'open';
const transactionStatements: string[] = [];
(withTransaction as jest.Mock).mockImplementation(async (work: (client: unknown) => Promise<unknown>) =>
  work({
    query: async (text: string, params?: unknown[]) => {
      transactionStatements.push(text.trim().split(/\s+/).slice(0, 3).join(' '));
      if (/^\s*(savepoint|release savepoint|rollback to savepoint)\b/i.test(text)) return { rows: [] };
      if (/for share/.test(text)) return { rows: [{}] };
      if (/^select state from pilot\.capture_takes/.test(text.trim())) {
        return { rows: takeStateAtInsert === null ? [] : [{ state: takeStateAtInsert }] };
      }
      return { rows: (await mockQuery(text, params)) ?? [] };
    },
  }),
);

/*
 * A Film Study row goes in on one held connection. Its statements still reach
 * `query`, so the tests read the insert where they always did.
 */
(withPoolClient as jest.Mock).mockImplementation(async (work: (client: unknown) => Promise<unknown>) =>
  work({ query: async (text: string, params?: unknown[]) => ({ rows: (await mockQuery(text, params)) ?? [] }) }),
);

afterEach(() => {
  jest.clearAllMocks();
  takeStateAtInsert = 'open';
  transactionStatements.length = 0;
});

function principal(overrides: Partial<PilotPrincipal>): PilotPrincipal {
  return {
    accountId: 'coach-1',
    role: 'coach',
    organizationId: 'org-1',
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'ppbf_local',
    ...overrides,
  };
}

function uploadRequest(fields: Record<string, string | Blob>) {
  const formData = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    formData.append(key, value);
  }
  return new NextRequest('http://localhost/api/pilot/video/upload', {
    method: 'POST',
    body: formData,
    headers: { 'content-length': '4096' },
  });
}

const videoFile = () => new File(
  [new Uint8Array([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0, 0, 0, 0])],
  'clip.mp4',
  { type: 'video/mp4' },
);

describe('POST /api/pilot/video/upload', () => {
  test('401 when unauthenticated', async () => {
    mockRequirePrincipal.mockRejectedValueOnce(new Error('Unauthorized'));
    const res = await POST(uploadRequest({ file: videoFile() }));
    expect(res.status).toBe(401);
  });

  test('403 for a role that cannot upload', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete' }));
    const res = await POST(uploadRequest({ file: videoFile() }));
    expect(res.status).toBe(403);
  });

  test('400 when file is missing', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    const res = await POST(uploadRequest({ title: 'no file here' }));
    expect(res.status).toBe(400);
  });

  test('415 for unsupported mime type', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    const badFile = new File([new Uint8Array([1])], 'doc.pdf', { type: 'application/pdf' });
    const res = await POST(uploadRequest({ file: badFile }));
    expect(res.status).toBe(415);
  });

  test('415 when the bytes do not match the declared video type', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    const spoofed = new File(
      [new Uint8Array([0x1a, 0x45, 0xdf, 0xa3])],
      'spoofed.mp4',
      { type: 'video/mp4' },
    );
    const res = await POST(uploadRequest({ file: spoofed }));
    expect(res.status).toBe(415);
  });

  test('403 when coach uploads for an unassigned athlete (coach-assignment enforcement)', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQueryOne.mockResolvedValueOnce(null);
    const res = await POST(uploadRequest({ file: videoFile(), athlete_id: 'ath-other' }));
    expect(res.status).toBe(403);
  });

  test('202 when coach uploads for an assigned athlete into quarantine', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    mockQuery.mockResolvedValueOnce([]);
    const res = await POST(uploadRequest({ file: videoFile(), athlete_id: 'ath-1' }));
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual(expect.objectContaining({
      status: 'quarantined',
      accepted_for_security_review: true,
    }));
  });

  test('the upload response says whether anything will actually scan the video', async () => {
    // Before #49 nothing in the platform could move a video off 'quarantined',
    // yet this response reported it accepted for security review. The claim
    // has to track the environment.
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQuery.mockResolvedValueOnce([]);
    const withoutScanner = await (await POST(uploadRequest({ file: videoFile() }))).json();
    expect(withoutScanner.scan_pending).toBe(false);
    expect(withoutScanner.message).toMatch(/no video scanner is configured/i);

    process.env.PPBF_VIDEO_CONTENT_SCAN = 'vision';
    try {
      mockRequirePrincipal.mockResolvedValueOnce(principal({}));
      mockQuery.mockResolvedValueOnce([]);
      const withScanner = await (await POST(uploadRequest({ file: videoFile() }))).json();
      expect(withScanner.scan_pending).toBe(true);
      expect(withScanner.message).toMatch(/until an automated scan clears it/i);
    } finally {
      delete process.env.PPBF_VIDEO_CONTENT_SCAN;
    }
  });

  test('202 when coach uploads an unattributed (team) video with no athlete_id', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQuery.mockResolvedValueOnce([]);
    const res = await POST(uploadRequest({ file: videoFile() }));
    expect(res.status).toBe(202);
    expect(mockQueryOne).not.toHaveBeenCalled();
  });

  /*
   * Audit CL-B13. The bytes go to storage before the row is written. If the
   * row then fails, the footage must not stay in the container with nothing
   * naming it -- no review, export or deletion could ever find it again.
   */
  test('a failed row insert deletes the footage it just stored, and still fails', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    // The database answered with a SQLSTATE: the statement failed for sure.
    mockQuery.mockRejectedValueOnce(Object.assign(new Error('insert failed'), { code: '23505' }));
    mockQueryOne.mockResolvedValueOnce(null); // the database confirms: no row
    const res = await POST(uploadRequest({ file: videoFile(), athlete_id: 'ath-1' }));
    expect(res.status).toBe(500);
    const uploadedPath = (uploadPilotVideoFile as jest.Mock).mock.calls[0][0];
    expect(uploadedPath).toMatch(/^org-1\//);
    expect(deletePilotVideoFile).toHaveBeenCalledTimes(1);
    expect(deletePilotVideoFile).toHaveBeenCalledWith(uploadedPath);
  });

  test.each(['ECONNRESET', 'EPIPE'])('FILMCAP-1 PR b: an insert sent and then cut off (%s) keeps the footage, since the row may still be committing', async (code) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    mockQuery.mockRejectedValueOnce(Object.assign(new Error('Connection terminated unexpectedly'), { code }));
    mockQueryOne.mockResolvedValueOnce(null); // not visible yet
    const res = await POST(uploadRequest({ file: videoFile(), athlete_id: 'ath-1' }));
    expect(res.status).toBe(500);
    expect(deletePilotVideoFile).not.toHaveBeenCalled();
  });

  test('FILMCAP-1 PR b: a connection lost before the insert was sent removes the footage: no row can come of it', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQuery.mockResolvedValueOnce([{ recording_session_id: 'rs-1', state: 'open' }]); // the take check
    // The pool cannot open the transaction: nothing reaches the database.
    (withTransaction as jest.Mock).mockRejectedValueOnce(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
    mockQueryOne.mockResolvedValueOnce(null);
    const res = await POST(uploadRequest({ file: videoFile(), capture_take_id: 'take-1', capture_source: 'in_app_recording' }));
    expect(res.status).toBe(500);
    expect(mockQuery.mock.calls.some(([text]) => String(text).includes('insert into pilot.video_sessions'))).toBe(false);
    const uploadedPath = (uploadPilotVideoFile as jest.Mock).mock.calls[0][0];
    expect(deletePilotVideoFile).toHaveBeenCalledTimes(1);
    expect(deletePilotVideoFile).toHaveBeenCalledWith(uploadedPath);
  });

  test('FILMCAP-1 PR b: a Film Study insert whose pool cannot connect removes the footage: nothing was sent', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }).mockResolvedValueOnce(null);
    (withPoolClient as jest.Mock).mockRejectedValueOnce(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
    const res = await POST(uploadRequest({ file: videoFile(), athlete_id: 'ath-1' }));
    expect(res.status).toBe(500);
    expect(deletePilotVideoFile).toHaveBeenCalledTimes(1);
  });

  test('FILMCAP-1 PR b: an insert the database refused removes the footage even when the lookup also fails', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }).mockRejectedValueOnce(new Error('lookup down'));
    mockQuery.mockRejectedValueOnce(Object.assign(new Error('duplicate key'), { code: '23505' }));
    const res = await POST(uploadRequest({ file: videoFile(), athlete_id: 'ath-1' }));
    expect(res.status).toBe(500);
    expect(deletePilotVideoFile).toHaveBeenCalledTimes(1);
  });

  test.each(['08006', '57P01', 'XX000'])('FILMCAP-1 PR b: an insert sent and then lost to %s (a connection or crash class) keeps the footage', async (code) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }).mockResolvedValueOnce(null);
    mockQuery.mockRejectedValueOnce(Object.assign(new Error('terminating connection'), { code }));
    const res = await POST(uploadRequest({ file: videoFile(), athlete_id: 'ath-1' }));
    expect(res.status).toBe(500);
    expect(deletePilotVideoFile).not.toHaveBeenCalled();
  });

  test('FILMCAP-1 PR b: an insert lost to a connection class keeps the footage when the lookup also fails', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }).mockRejectedValueOnce(new Error('lookup down'));
    mockQuery.mockRejectedValueOnce(Object.assign(new Error('terminating connection'), { code: '57P01' }));
    const res = await POST(uploadRequest({ file: videoFile(), athlete_id: 'ath-1' }));
    expect(res.status).toBe(500);
    expect(deletePilotVideoFile).not.toHaveBeenCalled();
  });

  test('a successful upload deletes nothing', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQuery.mockResolvedValueOnce([]);
    const res = await POST(uploadRequest({ file: videoFile() }));
    expect(res.status).toBe(202);
    expect(deletePilotVideoFile).not.toHaveBeenCalled();
  });

  test('if the clean-up delete also fails, the insert error is what the caller gets', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    // A distinct status, so a storage error leaking out instead (a plain 500)
    // would fail this test.
    mockQuery.mockRejectedValueOnce(new ConflictError('insert conflict'));
    mockQueryOne.mockResolvedValueOnce(null);
    (deletePilotVideoFile as jest.Mock).mockRejectedValueOnce(new Error('storage down'));
    const res = await POST(uploadRequest({ file: videoFile() }));
    expect(res.status).toBe(409);
    expect(deletePilotVideoFile).toHaveBeenCalledTimes(1);
  });

  test('an insert that reports failure but did commit keeps its footage and answers saved (FILMCAP-1 PR b, GO 9)', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    let storedPath = '';
    (uploadPilotVideoFile as jest.Mock).mockImplementationOnce(async (path: string) => { storedPath = path; });
    mockQuery.mockRejectedValueOnce(new Error('connection lost after commit'));
    mockQueryOne.mockImplementationOnce(async () => ({
      organization_id: 'org-1', uploaded_by_account_id: 'coach-1', athlete_id: null, capture_take_id: null,
      file_size_bytes: '12', title: 'clip.mp4', status: 'quarantined', blob_path: storedPath,
      camera_angle: null, camera_height: null, frame_width_px: null,
    }));
    const res = await POST(uploadRequest({ file: videoFile() }));
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual(expect.objectContaining({ already_saved: true, status: 'quarantined' }));
    expect(mockQueryOne).toHaveBeenCalledWith(
      expect.stringContaining('from pilot.video_sessions where video_session_id = $1'),
      [expect.stringMatching(/^[0-9a-f-]{36}$/)],
    );
    expect(deletePilotVideoFile).not.toHaveBeenCalled();
  });

  test('if the row lookup fails too, the footage is kept: a row may still name it', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQuery.mockRejectedValueOnce(new Error('insert failed'));
    mockQueryOne.mockRejectedValueOnce(new Error('database gone'));
    const res = await POST(uploadRequest({ file: videoFile() }));
    expect(res.status).toBe(500);
    expect(deletePilotVideoFile).not.toHaveBeenCalled();
  });

  test('403 when organization_admin uploads for an athlete outside their organization', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'organization_admin' }));
    mockQueryOne.mockResolvedValueOnce(null);
    const res = await POST(uploadRequest({ file: videoFile(), athlete_id: 'ath-other-org' }));
    expect(res.status).toBe(403);
  });
});

/*
 * CAP-VID-01. The capture surface sends a take; these are the refusals that
 * stop it producing footage the rest of the platform would mishandle.
 */
describe('a capture recording carries its take and its subject', () => {
  const OPEN_TAKE = [{ recording_session_id: 'rs-1', state: 'open' }];

  /*
   * The real coach-assignment check runs in these cases -- it is not stubbed,
   * because two tests above prove it REFUSES and stubbing it here would quietly
   * weaken them. queryOne answers that check with an assigned athlete, the same
   * way the existing 202 case does; query then answers the take lookup.
   */
  function assignedAthlete() {
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
  }

  /*
   * THE SAFEGUARDING REFUSAL. videoScanSweep only asserts guardian consent
   * when a video names an athlete -- a video with none "has no guardian to
   * ask". A dedicated learning-capture UI that filmed a minor and stored them
   * unattributed would therefore enter the vision content screen with that
   * check skipped. Refused on the server, so a client cannot simply omit it.
   */
  test('TS-ANON-01 -- a recording that NAMES an athlete is refused, because teaching media is anonymous', async () => {
    /*
     * THE RULE INVERTED BY OWNER DECISION. This test previously asserted the
     * opposite: that a take-backed recording without an athlete was refused.
     * Teaching media now names nobody, and the identifier is refused rather
     * than quietly stripped -- silently accepting it would leave a stale
     * client believing it had attributed the footage, and an identifier
     * arriving at this boundary with nothing to say it was ignored.
     */
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    assignedAthlete();
    mockQuery.mockResolvedValueOnce(OPEN_TAKE);

    const response = await POST(uploadRequest({
      file: videoFile(),
      capture_take_id: 'take-1',
      athlete_id: 'ath-1',
    }));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: expect.stringMatching(/anonymous/i) });
    expect(mockQuery.mock.calls.some(([sql]) => String(sql).includes('insert into pilot.video_sessions'))).toBe(false);
  });

  test('an ordinary ungrouped upload still needs no athlete -- this refusal is scoped to capture', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));

    const response = await POST(uploadRequest({ file: videoFile(), title: 'Team drill' }));

    expect(response.status).toBe(202);
  });

  /*
   * THE FILM STUDY RECORDER SENDS NO TAKE, ON PURPOSE -- a takeless upload is
   * what keeps its footage out of the recognition corpus. So the safeguarding
   * refusal cannot be keyed on take-presence: it is keyed on capture_source,
   * which says a dedicated recorder produced the bytes. Without these two, a
   * recorder could film a minor and store them unattributed, and the guardian
   * consent check videoScanSweep runs only for videos that name an athlete
   * would never fire.
   */
  test('a Film Study recording carries no take, and is still refused without an athlete', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));

    const response = await POST(
      uploadRequest({ file: videoFile(), capture_source: 'in_app_recording' }),
    );

    expect(response.status).toBe(400);
    expect(mockQuery.mock.calls.some(([sql]) => String(sql).includes('insert into pilot.video_sessions'))).toBe(false);
  });

  test('a Film Study recording that names its athlete is stored with no recognition session or take', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    assignedAthlete();

    const response = await POST(
      uploadRequest({
        file: videoFile(),
        athlete_id: 'ath-1',
        capture_source: 'in_app_recording',
      }),
    );

    expect(response.status).toBe(202);
    const insert = mockQuery.mock.calls.find(([sql]) => String(sql).includes('insert into pilot.video_sessions'));
    const params = insert?.[1] as unknown[];
    // recording_session_id, capture_take_id and the per-view identity. All
    // null is the whole Film Study contract: nothing here can join a take, so
    // nothing here can become corpus evidence.
    expect([params[10], params[11], params[12]]).toEqual([null, null, null]);
    expect(params[3]).toBe('ath-1');
    expect(params[15]).toBe('in_app_recording');
  });

  test('a take from another organization is not found, and nothing is stored', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    assignedAthlete();
    mockQuery.mockResolvedValueOnce([]);

    const response = await POST(
      uploadRequest({ file: videoFile(), capture_take_id: 'take-elsewhere', athlete_id: 'ath-1' }),
    );

    expect(response.status).toBe(404);
    expect(mockQuery.mock.calls.some(([sql]) => String(sql).includes('insert into pilot.video_sessions'))).toBe(false);
  });

  test('a closed take is refused rather than silently attaching to a finished attempt', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQuery.mockResolvedValueOnce([{ recording_session_id: 'rs-1', state: 'closed' }]);

    const response = await POST(
      uploadRequest({ file: videoFile(), capture_take_id: 'take-1' }),
    );

    expect(response.status).toBe(409);
    expect(uploadPilotVideoFile).not.toHaveBeenCalled();
  });

  test('FILMCAP-1 PR b: a closed take that also names an athlete is refused for the athlete first, and nothing is stored', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    assignedAthlete();
    mockQuery.mockResolvedValueOnce([{ recording_session_id: 'rs-1', state: 'closed' }]);

    const response = await POST(
      uploadRequest({ file: videoFile(), capture_take_id: 'take-1', athlete_id: 'ath-1' }),
    );

    expect(response.status).toBe(400);
    expect(uploadPilotVideoFile).not.toHaveBeenCalled();
  });

  /*
   * An angle chosen from the device is still an angle of this attempt, and
   * must not be labelled as something this app recorded. capture_source is
   * therefore declared rather than inferred from the presence of a take.
   */
  test('capture_source is taken from the request, so a chosen file is not called an in-app recording', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    assignedAthlete();
    mockQuery.mockResolvedValueOnce(OPEN_TAKE);

    const response = await POST(
      uploadRequest({
        file: videoFile(),
        capture_take_id: 'take-1',
        capture_source: 'file_upload',
      }),
    );

    expect(response.status).toBe(202);
    const insert = mockQuery.mock.calls.find(([sql]) => String(sql).includes('insert into pilot.video_sessions'));
    expect(insert?.[1]).toContain('file_upload');
  });

  test('an invented capture_source is refused rather than reaching the column check', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    assignedAthlete();
    mockQuery.mockResolvedValueOnce(OPEN_TAKE);

    const response = await POST(
      uploadRequest({
        file: videoFile(),
        capture_take_id: 'take-1',
        athlete_id: 'ath-1',
        capture_source: 'telepathy',
      }),
    );

    expect(response.status).toBe(400);
  });

  test('a recorded angle stores the session resolved from the take, never one the client named', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    assignedAthlete();
    mockQuery.mockResolvedValueOnce(OPEN_TAKE);

    const response = await POST(
      uploadRequest({
        file: videoFile(),
        capture_take_id: 'take-1',
        capture_source: 'in_app_recording',
        recording_session_id: 'rs-somebody-elses',
      }),
    );

    expect(response.status).toBe(202);
    const insert = mockQuery.mock.calls.find(([sql]) => String(sql).includes('insert into pilot.video_sessions'));
    expect(insert?.[1]).toContain('rs-1');
    expect(insert?.[1]).not.toContain('rs-somebody-elses');
  });

  test('an out-of-calendar recorded_at is refused rather than reaching a timestamptz column', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    assignedAthlete();
    mockQuery.mockResolvedValueOnce(OPEN_TAKE);

    const response = await POST(
      uploadRequest({
        file: videoFile(),
        capture_take_id: 'take-1',
        athlete_id: 'ath-1',
        recorded_at: '2026-02-30T12:00:00.000Z',
      }),
    );

    expect(response.status).toBe(400);
  });
});

/*
 * HOW A TAKE-BACKED FILE WAS FILMED (lane PUNCH-1, PR 1c; R1, comments
 * 7398079840 and 7398294454). The angle and height picked on the phone and the
 * frame size the browser read ride on the upload's own insert. An upload is
 * never refused over them: an invalid value, or one the database cannot take
 * yet, is stored without, and the response says which and why.
 */
describe('the angle, height and frame size of a take-backed file', () => {
  const OPEN_TAKE = [{ recording_session_id: 'rs-1', state: 'open' }];
  const FACTS = { camera_angle: 'front_45', camera_height: 'chest', frame_width_px: '1920', frame_height_px: '1080' };
  const FACT_COLUMNS = 'camera_angle, camera_height, frame_width_px, frame_height_px';

  // Queued one-shot answers outlive clearAllMocks, so each case here starts
  // from empty queues and queues only what it uses.
  beforeEach(() => {
    mockQuery.mockReset();
    mockQueryOne.mockReset();
  });

  const inserts = () => mockQuery.mock.calls.filter(([sql]) => String(sql).includes('insert into pilot.video_sessions'));

  function takeUpload(fields: Record<string, string>) {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQuery.mockResolvedValueOnce(OPEN_TAKE);
    return POST(uploadRequest({ file: videoFile(), capture_take_id: 'take-1', capture_source: 'in_app_recording', ...fields }));
  }

  test('all four are stored on the same insert as the file, and the response says each was saved', async () => {
    const response = await takeUpload(FACTS);
    expect(response.status).toBe(202);
    expect(inserts()).toHaveLength(1);
    const [sql, params] = inserts()[0];
    expect(String(sql)).toContain(FACT_COLUMNS);
    expect((params as unknown[]).slice(16)).toEqual(['front_45', 'chest', 1920, 1080]);
    expect((await response.json()).file_marks).toEqual({ camera_angle: 'saved', camera_height: 'saved', frame_size: 'saved' });
  });

  test('a file sent with none of them is stored exactly as before', async () => {
    const response = await takeUpload({});
    expect(response.status).toBe(202);
    expect(inserts()).toHaveLength(1);
    expect(String(inserts()[0][0])).not.toContain('camera_angle');
    expect(inserts()[0][1]).toHaveLength(16);
    expect((await response.json()).file_marks).toEqual({ camera_angle: 'not_sent', camera_height: 'not_sent', frame_size: 'not_sent' });
  });

  test('before the migration the file is stored without them, once, and the response says they were not saved yet', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQuery.mockResolvedValueOnce(OPEN_TAKE);
    mockQuery.mockRejectedValueOnce(Object.assign(new Error('column "camera_angle" does not exist'), { code: '42703' }));
    const response = await POST(uploadRequest({ file: videoFile(), capture_take_id: 'take-1', ...FACTS }));
    expect(response.status).toBe(202);
    expect(inserts()).toHaveLength(2);
    expect(String(inserts()[0][0])).toContain(FACT_COLUMNS);
    expect(String(inserts()[1][0])).not.toContain('camera_angle');
    // The same row both times: the second insert is not a different file.
    expect(inserts()[1][1]).toEqual((inserts()[0][1] as unknown[]).slice(0, 16));
    expect(deletePilotVideoFile).not.toHaveBeenCalled();
    expect(mockQueryOne).not.toHaveBeenCalled();
    expect((await response.json()).file_marks).toEqual({
      camera_angle: 'not_saved',
      camera_height: 'not_saved',
      frame_size: 'not_saved',
      not_saved_reasons: { camera_angle: 'not_available_yet', camera_height: 'not_available_yet', frame_size: 'not_available_yet' },
    });
  });

  test('a value the database refuses is dropped, the file is stored, and the response says so', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQuery.mockResolvedValueOnce(OPEN_TAKE);
    mockQuery.mockRejectedValueOnce(Object.assign(new Error('violates check constraint'), { code: '23514' }));
    const response = await POST(uploadRequest({ file: videoFile(), capture_take_id: 'take-1', camera_angle: 'side' }));
    expect(response.status).toBe(202);
    expect(inserts()).toHaveLength(2);
    expect((await response.json()).file_marks).toEqual({
      camera_angle: 'not_saved',
      camera_height: 'not_sent',
      frame_size: 'not_sent',
      not_saved_reasons: { camera_angle: 'not_accepted' },
    });
  });

  /* 1c review A: a check refusing one fact must not cost the others. The
     route's own lists should catch every such value first, so each refusal
     is also logged by its check's name. */
  describe('a refusal by one fact\'s own check', () => {
    let warn: jest.SpyInstance;
    beforeEach(() => {
      warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    });
    afterEach(() => warn.mockRestore());

    const refusedBy = (constraint: string) =>
      Object.assign(new Error('violates check constraint'), { code: '23514', constraint });

    test('sets aside only that fact; the others are stored on the next insert', async () => {
      mockRequirePrincipal.mockResolvedValueOnce(principal({}));
      mockQuery.mockResolvedValueOnce(OPEN_TAKE);
      mockQuery.mockRejectedValueOnce(refusedBy('video_sessions_camera_angle_check'));
      const response = await POST(uploadRequest({ file: videoFile(), capture_take_id: 'take-1', ...FACTS }));
      expect(response.status).toBe(202);
      expect(inserts()).toHaveLength(2);
      expect(String(inserts()[1][0])).toContain(FACT_COLUMNS);
      expect((inserts()[1][1] as unknown[]).slice(16)).toEqual([null, 'chest', 1920, 1080]);
      expect((await response.json()).file_marks).toEqual({
        camera_angle: 'not_saved',
        camera_height: 'saved',
        frame_size: 'saved',
        not_saved_reasons: { camera_angle: 'not_accepted' },
      });
      expect(warn).toHaveBeenCalledWith('video upload fact refused by a check', { constraint: 'video_sessions_camera_angle_check' });
      expect(deletePilotVideoFile).not.toHaveBeenCalled();
    });

    test('two refused facts take two tries, and the third insert carries the one left', async () => {
      mockRequirePrincipal.mockResolvedValueOnce(principal({}));
      mockQuery.mockResolvedValueOnce(OPEN_TAKE);
      mockQuery.mockRejectedValueOnce(refusedBy('video_sessions_frame_size_check'));
      mockQuery.mockRejectedValueOnce(refusedBy('video_sessions_camera_height_check'));
      const response = await POST(uploadRequest({ file: videoFile(), capture_take_id: 'take-1', ...FACTS }));
      expect(response.status).toBe(202);
      expect(inserts()).toHaveLength(3);
      expect((inserts()[1][1] as unknown[]).slice(16)).toEqual(['front_45', 'chest', null, null]);
      expect((inserts()[2][1] as unknown[]).slice(16)).toEqual(['front_45', null, null, null]);
      expect((await response.json()).file_marks).toEqual({
        camera_angle: 'saved',
        camera_height: 'not_saved',
        frame_size: 'not_saved',
        not_saved_reasons: { camera_height: 'not_accepted', frame_size: 'not_accepted' },
      });
    });

    test('a refusal by any other check sets all of them aside, and the insert without them is tried', async () => {
      mockRequirePrincipal.mockResolvedValueOnce(principal({}));
      mockQuery.mockResolvedValueOnce(OPEN_TAKE);
      mockQuery.mockRejectedValueOnce(refusedBy('video_sessions_status_check'));
      const response = await POST(uploadRequest({ file: videoFile(), capture_take_id: 'take-1', ...FACTS }));
      expect(response.status).toBe(202);
      expect(inserts()).toHaveLength(2);
      expect(String(inserts()[1][0])).not.toContain('camera_angle');
      expect((await response.json()).file_marks).toEqual({
        camera_angle: 'not_saved',
        camera_height: 'not_saved',
        frame_size: 'not_saved',
        not_saved_reasons: { camera_angle: 'not_accepted', camera_height: 'not_accepted', frame_size: 'not_accepted' },
      });
    });
  });

  test('any other failure is the insert\'s own: no second insert, and the stored bytes are cleaned up as before', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQuery.mockResolvedValueOnce(OPEN_TAKE);
    mockQuery.mockRejectedValueOnce(Object.assign(new Error('deadlock'), { code: '40P01' }));
    mockQueryOne.mockResolvedValueOnce(null);
    const response = await POST(uploadRequest({ file: videoFile(), capture_take_id: 'take-1', ...FACTS }));
    expect(response.status).toBe(500);
    expect(inserts()).toHaveLength(1);
    expect(deletePilotVideoFile).toHaveBeenCalledTimes(1);
  });

  test('if the insert without them fails too, that failure is handled as before', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQuery.mockResolvedValueOnce(OPEN_TAKE);
    mockQuery.mockRejectedValueOnce(Object.assign(new Error('no column'), { code: '42703' }));
    mockQuery.mockRejectedValueOnce(new ConflictError('insert conflict'));
    mockQueryOne.mockResolvedValueOnce(null);
    const response = await POST(uploadRequest({ file: videoFile(), capture_take_id: 'take-1', ...FACTS }));
    expect(response.status).toBe(409);
    expect(inserts()).toHaveLength(2);
    expect(deletePilotVideoFile).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['an angle off the list', { camera_angle: 'drone' }, 'camera_angle', 'not_on_the_list'],
    ['an angle in capitals', { camera_angle: 'FRONT' }, 'camera_angle', 'not_on_the_list'],
    ['a height off the list', { camera_height: 'knee' }, 'camera_height', 'not_on_the_list'],
    ['a width of 0', { frame_width_px: '0', frame_height_px: '1080' }, 'frame_size', 'not_a_frame_size'],
    ['a width with no height', { frame_width_px: '1920' }, 'frame_size', 'not_a_frame_size'],
    ['a height with no width', { frame_height_px: '1080' }, 'frame_size', 'not_a_frame_size'],
    ['a side over 16384', { frame_width_px: '16385', frame_height_px: '1080' }, 'frame_size', 'not_a_frame_size'],
    ['a fraction', { frame_width_px: '1920.5', frame_height_px: '1080' }, 'frame_size', 'not_a_frame_size'],
    ['a negative side', { frame_width_px: '-1920', frame_height_px: '1080' }, 'frame_size', 'not_a_frame_size'],
    ['an exponent', { frame_width_px: '2e3', frame_height_px: '1080' }, 'frame_size', 'not_a_frame_size'],
    // Number() reads both of these as 1920: only the digits check stands in the way (1c review B).
    ['a side in hex', { frame_width_px: '0x780', frame_height_px: '1080' }, 'frame_size', 'not_a_frame_size'],
    ['a side in binary', { frame_width_px: '0b11110000000', frame_height_px: '1080' }, 'frame_size', 'not_a_frame_size'],
    ['a height given as an angle', { camera_height: 'front' }, 'camera_height', 'not_on_the_list'],
  ])('%s is not saved, says why, and the file is still stored without it', async (_label, fields, key, reason) => {
    const response = await takeUpload(fields as Record<string, string>);
    expect(response.status).toBe(202);
    expect(inserts()).toHaveLength(1);
    expect(String(inserts()[0][0])).not.toContain('camera_angle');
    const marks = (await response.json()).file_marks;
    expect(marks[key]).toBe('not_saved');
    expect(marks.not_saved_reasons).toEqual({ [key]: reason });
  });

  test('a bad value does not cost the good ones: they are still stored', async () => {
    const response = await takeUpload({ camera_angle: 'drone', camera_height: 'floor', frame_width_px: '720', frame_height_px: '1280' });
    expect(response.status).toBe(202);
    expect((inserts()[0][1] as unknown[]).slice(16)).toEqual([null, 'floor', 720, 1280]);
    expect((await response.json()).file_marks).toEqual({
      camera_angle: 'not_saved',
      camera_height: 'saved',
      frame_size: 'saved',
      not_saved_reasons: { camera_angle: 'not_on_the_list' },
    });
  });

  test('the largest side, 16384 px, is stored', async () => {
    const response = await takeUpload({ frame_width_px: '16384', frame_height_px: '1' });
    expect((inserts()[0][1] as unknown[]).slice(16)).toEqual([null, null, 16384, 1]);
    expect((await response.json()).file_marks.frame_size).toBe('saved');
  });

  test('a Film Study upload never carries them, and the response says why', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    const response = await POST(uploadRequest({ file: videoFile(), athlete_id: 'ath-1', capture_source: 'in_app_recording', ...FACTS }));
    expect(response.status).toBe(202);
    expect(inserts()).toHaveLength(1);
    expect(String(inserts()[0][0])).not.toContain('camera_angle');
    expect((await response.json()).file_marks).toEqual({
      camera_angle: 'not_saved',
      camera_height: 'not_saved',
      frame_size: 'not_saved',
      not_saved_reasons: { camera_angle: 'not_teaching_footage', camera_height: 'not_teaching_footage', frame_size: 'not_teaching_footage' },
    });
  });
});

describe('WRONGREC-1 PR c: a take closed while the bytes were stored gets no row (11E-F6)', () => {
  const OPEN_TAKE = [{ recording_session_id: 'rs-1', state: 'open' }];
  const takeInserts = () => mockQuery.mock.calls.filter(([sql]) => String(sql).includes('insert into pilot.video_sessions'));

  test('WRONGREC-1 PR c a take closed after the first check is refused at the insert: 409, no row, the bytes removed', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQuery.mockResolvedValueOnce(OPEN_TAKE);
    // Next take was pressed on another phone while the bytes were going to storage.
    takeStateAtInsert = 'closed';
    const response = await POST(uploadRequest({ file: videoFile(), capture_take_id: 'take-1', capture_source: 'file_upload' }));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'That attempt is already closed. Start the next take and record again.' });
    expect(uploadPilotVideoFile).toHaveBeenCalledTimes(1);
    expect(takeInserts()).toHaveLength(0);
    expect(deletePilotVideoFile).toHaveBeenCalledTimes(1);
    // The session was locked before the take was read, the order advanceTake and closeRecordingSession use.
    expect(transactionStatements.slice(0, 2)).toEqual(['select 1 from', 'select state from']);
  });

  test('WRONGREC-1 PR c a take still open at the insert is stored on its take, as before', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQuery.mockResolvedValueOnce(OPEN_TAKE);
    const response = await POST(uploadRequest({ file: videoFile(), capture_take_id: 'take-1', capture_source: 'file_upload' }));
    expect(response.status).toBe(202);
    expect(takeInserts()).toHaveLength(1);
    expect((takeInserts()[0][1] as unknown[])[11]).toBe('take-1');
    expect(deletePilotVideoFile).not.toHaveBeenCalled();
  });

  test('WRONGREC-1 PR c a fact the database refuses is set aside under a savepoint, and the row still goes in', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQuery.mockResolvedValueOnce(OPEN_TAKE);
    mockQuery.mockRejectedValueOnce(Object.assign(new Error('column "camera_angle" does not exist'), { code: '42703' }));
    const response = await POST(uploadRequest({ file: videoFile(), capture_take_id: 'take-1', camera_angle: 'front_45' }));
    expect(response.status).toBe(202);
    expect(takeInserts()).toHaveLength(2);
    expect(transactionStatements).toContain('rollback to savepoint');
    expect(deletePilotVideoFile).not.toHaveBeenCalled();
  });

  test('WRONGREC-1 PR c an upload with no take uses no transaction, as before', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    const response = await POST(uploadRequest({ file: videoFile(), title: 'Team drill' }));
    expect(response.status).toBe(202);
    expect(withTransaction).not.toHaveBeenCalled();
  });
});

describe('FILMCAP-1 (11E-F2): a saved upload answers as saved', () => {
  test.each([
    ['the event write throws', true, false],
    ['the telemetry write throws', false, true],
    ['both throw', true, true],
  ])('FILMCAP-1 %s: 202, one row, nothing deleted, each failure logged by its code only', async (_case, eventFails, telemetryFails) => {
    const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    if (eventFails) (emitShadowEvent as jest.Mock).mockRejectedValueOnce(Object.assign(new Error('event down'), { code: '57P01' }));
    if (telemetryFails) (writeShadowTelemetryEvent as jest.Mock).mockRejectedValueOnce(Object.assign(new Error('telemetry down'), { code: '53300' }));
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    mockQuery.mockResolvedValueOnce([]);

    const res = await POST(uploadRequest({ file: videoFile(), athlete_id: 'ath-1' }));

    expect(res.status).toBe(202);
    expect(await res.json()).toEqual(expect.objectContaining({ status: 'quarantined', video_session_id: expect.any(String) }));
    const inserts = mockQuery.mock.calls.filter(([text]) => String(text).includes('insert into pilot.video_sessions'));
    expect(inserts).toHaveLength(1);
    expect(uploadPilotVideoFile).toHaveBeenCalledTimes(1);
    expect(deletePilotVideoFile).not.toHaveBeenCalled();
    expect(emitShadowEvent).toHaveBeenCalledTimes(1);
    expect(writeShadowTelemetryEvent).toHaveBeenCalledTimes(1);
    const lines = logged.mock.calls.filter(([message]) => String(message).startsWith('video upload saved'));
    expect(lines.map(([, detail]) => detail)).toEqual([
      ...(eventFails ? [{ step: 'shadow_event', code: '57P01' }] : []),
      ...(telemetryFails ? [{ step: 'telemetry', code: '53300' }] : []),
    ]);
    logged.mockRestore();
  });

  test('FILMCAP-1 a write that hangs does not hold the 202: after its deadline the answer goes and the timeout is logged', async () => {
    jest.useFakeTimers();
    try {
      const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      (emitShadowEvent as jest.Mock).mockReturnValueOnce(new Promise(() => undefined));
      mockRequirePrincipal.mockResolvedValueOnce(principal({}));
      mockQuery.mockResolvedValueOnce([]);
      const pending = POST(uploadRequest({ file: videoFile() }));
      await jest.advanceTimersByTimeAsync(5_000);
      const res = await pending;
      expect(res.status).toBe(202);
      expect(logged.mock.calls.filter(([m]) => String(m).startsWith('video upload saved')).map(([, d]) => d))
        .toEqual([{ step: 'shadow_event', code: 'timeout' }]);
      logged.mockRestore();
    } finally {
      jest.useRealTimers();
    }
  });

  test('FILMCAP-1 a code that is not a SQLSTATE is not logged', async () => {
    const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    (emitShadowEvent as jest.Mock).mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'host db.internal refused' }));
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQuery.mockResolvedValueOnce([]);
    const res = await POST(uploadRequest({ file: videoFile() }));
    expect(res.status).toBe(202);
    expect(logged.mock.calls.filter(([m]) => String(m).startsWith('video upload saved')).map(([, d]) => d))
      .toEqual([{ step: 'shadow_event', code: null }]);
    logged.mockRestore();
  });
});

describe('FILMCAP-1 PR b: one recording is stored once, however often it is sent', () => {
  const ID = '0b6a2f6e-4c1d-4a8e-9f2b-3c4d5e6f7a8b';
  const filmStudyRow = (overrides: Record<string, unknown> = {}) => ({
    organization_id: 'org-1', uploaded_by_account_id: 'coach-1', athlete_id: 'ath-1', capture_take_id: null,
    file_size_bytes: '12', title: 'Southpaw counters', status: 'quarantined', blob_path: `org-1/${ID}/first/source.mp4`,
    camera_angle: null, camera_height: null, frame_width_px: null,
    ...overrides,
  });
  const inserts = () => mockQuery.mock.calls.filter(([text]) => String(text).includes('insert into pilot.video_sessions'));

  test('FILMCAP-1 a first send stores under the page\'s id, in its own attempt folder', async () => {
    mockQueryOne.mockReset();
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }).mockResolvedValueOnce(null);
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQuery.mockResolvedValueOnce([]);
    const res = await POST(uploadRequest({ file: videoFile(), athlete_id: 'ath-1', capture_source: 'in_app_recording', video_session_id: ID.toUpperCase() }));
    expect(res.status).toBe(202);
    // The row's key is the gym's hash of the page's id, never the page's id itself.
    const rowId = rowIdFor('org-1', ID);
    expect(rowId).not.toBe(ID);
    expect(rowIdFor('org-2', ID)).not.toBe(rowId);
    expect((await res.json()).video_session_id).toBe(rowId);
    const [path] = (uploadPilotVideoFile as jest.Mock).mock.calls[0]!;
    expect(path).toMatch(new RegExp(`^org-1/${rowId}/[0-9a-f-]{36}/source\\.mp4$`));
    expect(inserts()[0]![1]![0]).toBe(rowId);
    expect(mockQueryOne.mock.calls.find(([text]) => String(text).includes('from pilot.video_sessions'))![1]).toEqual([rowId]);
  });

  test('FILMCAP-1 a matching repeat is "already saved", from the row, and stores, deletes and inserts nothing', async () => {
    mockQueryOne.mockReset();
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }).mockResolvedValueOnce(filmStudyRow({ status: 'ready' }));
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    const res = await POST(uploadRequest({ file: videoFile(), athlete_id: 'ath-1', capture_source: 'in_app_recording', video_session_id: ID }));
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body).toEqual(expect.objectContaining({ video_session_id: rowIdFor('org-1', ID), already_saved: true, status: 'ready', title: 'Southpaw counters' }));
    expect(body.message).not.toMatch(/watch|play/i);
    expect(uploadPilotVideoFile).not.toHaveBeenCalled();
    expect(deletePilotVideoFile).not.toHaveBeenCalled();
    expect(inserts()).toHaveLength(0);
  });

  test.each([
    ['another gym', { organization_id: 'org-2' }],
    ['another uploader', { uploaded_by_account_id: 'coach-2' }],
    ['another athlete', { athlete_id: 'ath-2' }],
    ['another size', { file_size_bytes: '13' }],
    ['a take, where this send has none', { capture_take_id: 'take-1', athlete_id: null }],
  ] as Array<[string, Record<string, unknown>]>)('FILMCAP-1 the same id from %s: the same plain 409, and neither the row nor any file is touched', async (_case, rowChange) => {
    mockQueryOne.mockReset();
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }).mockResolvedValueOnce(filmStudyRow(rowChange));
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    const res = await POST(uploadRequest({ file: videoFile(), athlete_id: 'ath-1', capture_source: 'in_app_recording', video_session_id: ID }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'That recording could not be matched. Save it to this phone or record again.', reason: 'not_matched' });
    expect(uploadPilotVideoFile).not.toHaveBeenCalled();
    expect(deletePilotVideoFile).not.toHaveBeenCalled();
    expect(mockQuery.mock.calls.some(([text]) => /insert|update|delete/i.test(String(text)))).toBe(false);
  });

  test('FILMCAP-1 the same id for another take: the same plain 409, nothing touched', async () => {
    mockQueryOne.mockReset();
    mockQueryOne.mockResolvedValueOnce(filmStudyRow({ athlete_id: null, capture_take_id: 'take-other' }));
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQuery.mockResolvedValueOnce([{ recording_session_id: 'rs-1', state: 'open' }]);
    const res = await POST(uploadRequest({ file: videoFile(), capture_take_id: 'take-1', capture_source: 'in_app_recording', video_session_id: ID }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'That recording could not be matched. Save it to this phone or record again.', reason: 'not_matched' });
    expect(uploadPilotVideoFile).not.toHaveBeenCalled();
    expect(deletePilotVideoFile).not.toHaveBeenCalled();
  });

  test('FILMCAP-1 a repeat after its take closed is saved, not refused, with the marks read from the row', async () => {
    mockQueryOne.mockReset();
    mockQueryOne.mockResolvedValueOnce(filmStudyRow({ athlete_id: null, capture_take_id: 'take-1', camera_angle: 'front', camera_height: null }));
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQuery.mockResolvedValueOnce([{ recording_session_id: 'rs-1', state: 'closed' }]);
    const res = await POST(uploadRequest({
      file: videoFile(), capture_take_id: 'take-1', capture_source: 'in_app_recording', video_session_id: ID,
      camera_angle: 'front', camera_height: 'chest',
    }));
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body.already_saved).toBe(true);
    expect(body.file_marks).toEqual(expect.objectContaining({ camera_angle: 'saved', camera_height: 'not_saved', frame_size: 'not_sent' }));
    // A valid mark that was sent and is not on the row reads not_saved.
    expect(body.file_marks.not_saved_reasons).toEqual({ camera_height: 'not_accepted' });
    expect(uploadPilotVideoFile).not.toHaveBeenCalled();
  });

  test('FILMCAP-1 an id that is not a UUID is refused before anything is stored', async () => {
    mockQueryOne.mockReset();
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    const res = await POST(uploadRequest({ file: videoFile(), athlete_id: 'ath-1', capture_source: 'in_app_recording', video_session_id: 'not-an-id' }));
    expect(res.status).toBe(400);
    expect(uploadPilotVideoFile).not.toHaveBeenCalled();
  });

  test('FILMCAP-1 every check runs before the lookup: an athlete outside the gym is 403 and the id is never read', async () => {
    mockQueryOne.mockReset();
    mockQueryOne.mockResolvedValueOnce(null); // athlete access refused
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    const res = await POST(uploadRequest({ file: videoFile(), athlete_id: 'ath-other', capture_source: 'in_app_recording', video_session_id: ID }));
    expect(res.status).toBe(403);
    expect(mockQueryOne).toHaveBeenCalledTimes(1);
    expect(uploadPilotVideoFile).not.toHaveBeenCalled();
  });

  test('FILMCAP-1 a send that lost the race removes only its own file and answers as the repeat it is', async () => {
    mockQueryOne.mockReset();
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }).mockResolvedValueOnce(null).mockResolvedValueOnce(filmStudyRow());
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQuery.mockRejectedValueOnce(Object.assign(new Error('duplicate key'), { code: '23505' }));
    const res = await POST(uploadRequest({ file: videoFile(), athlete_id: 'ath-1', capture_source: 'in_app_recording', video_session_id: ID }));
    expect(res.status).toBe(202);
    expect((await res.json()).already_saved).toBe(true);
    const [ownPath] = (uploadPilotVideoFile as jest.Mock).mock.calls[0]!;
    expect(deletePilotVideoFile).toHaveBeenCalledTimes(1);
    expect(deletePilotVideoFile).toHaveBeenCalledWith(ownPath);
    expect(ownPath).not.toBe(filmStudyRow().blob_path);
  });

  test('FILMCAP-1 a failed insert with no row under the id: the first error stands and only its own file goes', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mockQueryOne.mockReset();
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }).mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQuery.mockRejectedValueOnce(Object.assign(new Error('deadlock'), { code: '40P01' }));
    const res = await POST(uploadRequest({ file: videoFile(), athlete_id: 'ath-1', capture_source: 'in_app_recording', video_session_id: ID }));
    expect(res.status).toBe(500);
    const [ownPath] = (uploadPilotVideoFile as jest.Mock).mock.calls[0]!;
    expect(deletePilotVideoFile).toHaveBeenCalledTimes(1);
    expect(deletePilotVideoFile).toHaveBeenCalledWith(ownPath);
    (console.error as jest.Mock).mockRestore();
  });
});

/*
 * FILMCAP-1 PR b, GO 14. Every refusal that exists today still comes back for a
 * first send that carries an id, with the same status and words, and nothing is
 * stored. The repeat lookup runs only after all of them; for a closed take it
 * runs, finds no row, and the take's refusal stands.
 */
describe('FILMCAP-1 PR b: a first send with an id meets every refusal it met before', () => {
  const ID = '3c6a2f6e-4c1d-4a8e-9f2b-3c4d5e6f7a8b';
  const lookups = () => mockQueryOne.mock.calls.filter(([text]) => String(text).includes('from pilot.video_sessions'));
  beforeEach(() => {
    mockQuery.mockReset();
    mockQueryOne.mockReset();
    (uploadPilotVideoFile as jest.Mock).mockClear();
  });

  const textFile = () => new File(['plain text'], 'notes.txt', { type: 'text/plain' });
  const fakeMp4 = () => new File([new Uint8Array(16)], 'clip.mp4', { type: 'video/mp4' });
  const cases: Array<[string, number, RegExp, Record<string, string | Blob>, () => void]> = [
    ['no file', 400, /^Missing video file$/, {}, () => undefined],
    ['a type that is not video', 415, /^Only bounded MP4/, { file: textFile() }, () => undefined],
    ['bytes that are not the declared type', 415, /^The video content does not match/, { file: fakeMp4() }, () => undefined],
    ['a title over 200 characters', 400, /^Video title or notes exceed/, { file: videoFile(), title: 'x'.repeat(201) }, () => undefined],
    ['an unknown capture_source', 400, /^Unsupported capture_source/, { file: videoFile(), capture_source: 'camera_roll' }, () => undefined],
    ['a take from another gym', 404, /^Not found: no such capture take$/, { file: videoFile(), capture_take_id: 'take-x' }, () => mockQuery.mockResolvedValueOnce([])],
    ['a take that names an athlete', 400, /^Teach Shadow footage is anonymous/, { file: videoFile(), capture_take_id: 'take-1', athlete_id: 'ath-1' }, () => {
      mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
      mockQuery.mockResolvedValueOnce([{ recording_session_id: 'rs-1', state: 'open' }]);
    }],
    ['a recording with no athlete and no take', 400, /^A recording must say which athlete/, { file: videoFile(), capture_source: 'in_app_recording' }, () => undefined],
    ['a recorded_at that is not a real day', 400, /^Unsupported recorded_at/, { file: videoFile(), athlete_id: 'ath-1', recorded_at: '2026-02-30T10:00:00Z' }, () => {
      mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    }],
  ];

  test.each(cases)('FILMCAP-1 %s: the same refusal, no lookup, nothing stored', async (_name, status, words, fields, arrange) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    arrange();
    const res = await POST(uploadRequest({ ...fields, video_session_id: ID }));
    expect(res.status).toBe(status);
    expect((await res.json()).error).toMatch(words);
    expect(lookups()).toHaveLength(0);
    expect(uploadPilotVideoFile).not.toHaveBeenCalled();
  });

  test('FILMCAP-1 a closed take, never sent before: looked up, no row, the same 409, nothing stored', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQuery.mockResolvedValueOnce([{ recording_session_id: 'rs-1', state: 'closed' }]);
    mockQueryOne.mockResolvedValueOnce(null);
    const res = await POST(uploadRequest({ file: videoFile(), capture_take_id: 'take-1', video_session_id: ID }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'That attempt is already closed. Start the next take and record again.' });
    expect(lookups()).toHaveLength(1);
    expect(uploadPilotVideoFile).not.toHaveBeenCalled();
  });
});
