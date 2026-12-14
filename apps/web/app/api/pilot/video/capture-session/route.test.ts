import { NextRequest } from 'next/server';

import { GET, POST } from './route';
import {
  advanceShownTake,
  closeRecordingSession,
  createRecordingSession,
  findMyOpenSession,
  findOpenSessionByJoinCode,
  forgetSessionJoin,
  getOpenTake,
  getSessionById,
  listTakeFiles,
  recordSessionJoin,
} from '@/src/server/pilot/captureSessions';
import { ConflictError, NotFoundError, ValidationError } from '@/src/server/pilot/errors';
import { requirePrincipal } from '@/src/server/pilot/http';
import { readFileFacts, readTakeMarks, setFileMarks, setTakeMarks } from '@/src/server/pilot/teachShadow/takeMarks';

jest.mock('@/src/server/pilot/captureSessions', () => {
  const actual = jest.requireActual('@/src/server/pilot/captureSessions');
  return {
    ...actual,
    createRecordingSession: jest.fn(),
    findMyOpenSession: jest.fn(),
    findOpenSessionByJoinCode: jest.fn(),
    getSessionById: jest.fn(),
    getOpenTake: jest.fn(),
    advanceShownTake: jest.fn(),
    closeRecordingSession: jest.fn(),
    listTakeFiles: jest.fn(),
    recordSessionJoin: jest.fn(),
    forgetSessionJoin: jest.fn(),
  };
});

// The take marks (PUNCH-1 1c). Their SQL runs against a real database in
// teachShadowTakeMarks.pg.test.ts; here only what the route does with them.
// By default the migration is not applied, which is today's payload.
jest.mock('@/src/server/pilot/teachShadow/takeMarks', () => {
  const actual = jest.requireActual('@/src/server/pilot/teachShadow/takeMarks');
  return { ...actual, readTakeMarks: jest.fn(), readFileFacts: jest.fn(), setTakeMarks: jest.fn(), setFileMarks: jest.fn() };
});

/*
 * Doubled so these tests stay about the ROUTE. Access control has its own
 * suite; nothing about a participant or a consent is involved in starting a
 * teaching session any more.
 */
jest.mock('@/src/server/pilot/access', () => {
  const actual = jest.requireActual('@/src/server/pilot/access');
  return { ...actual, assertActorCanAccessAthlete: jest.fn(async () => undefined) };
});
jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

const mockRequirePrincipal = jest.mocked(requirePrincipal);
const mockCreate = jest.mocked(createRecordingSession);
const mockFindByCode = jest.mocked(findOpenSessionByJoinCode);
const mockFindMine = jest.mocked(findMyOpenSession);
const mockGetSession = jest.mocked(getSessionById);
const mockGetOpenTake = jest.mocked(getOpenTake);
const mockAdvance = jest.mocked(advanceShownTake);
const mockClose = jest.mocked(closeRecordingSession);
const mockListFiles = jest.mocked(listTakeFiles);
const mockRecordJoin = jest.mocked(recordSessionJoin);
const mockForgetJoin = jest.mocked(forgetSessionJoin);
const mockReadMarks = jest.mocked(readTakeMarks);
const mockReadFacts = jest.mocked(readFileFacts);
const mockSetMarks = jest.mocked(setTakeMarks);
const mockSetFileMarks = jest.mocked(setFileMarks);

const SESSION = {
  recordingSessionId: 'rs-1',
  organizationId: 'org-a',
  createdByAccountId: 'acct-coach',
  trainingContext: 'heavy_bag' as const,
  joinCode: 'H7K2QP',
  state: 'open' as const,
  createdAt: '2026-09-23T10:00:00Z',
};

const TAKE = {
  captureTakeId: 'take-1',
  recordingSessionId: 'rs-1',
  takeNumber: 1,
  state: 'open' as const,
  createdAt: '2026-09-23T10:00:00Z',
};

function principal(role: string, overrides: Record<string, unknown> = {}) {
  return { accountId: 'acct-coach', role, organizationId: 'org-a', athleteId: null, ...overrides } as never;
}

function jsonRequest(body: unknown): NextRequest {
  return new NextRequest('https://ppbf.example/api/pilot/video/capture-session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function getRequest(qs = ''): NextRequest {
  return new NextRequest(`https://ppbf.example/api/pilot/video/capture-session${qs}`);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockCreate.mockResolvedValue({ session: SESSION, take: TAKE });
  mockFindByCode.mockResolvedValue(SESSION);
  mockGetSession.mockResolvedValue(SESSION);
  mockGetOpenTake.mockResolvedValue(TAKE);
  mockAdvance.mockResolvedValue({ take: { ...TAKE, captureTakeId: 'take-2', takeNumber: 2 }, movedOnElsewhere: false });
  mockClose.mockResolvedValue(undefined);
  mockListFiles.mockResolvedValue([]);
  mockReadMarks.mockResolvedValue('not_applied');
  mockReadFacts.mockResolvedValue('not_applied');
  mockRecordJoin.mockResolvedValue(true);
  mockForgetJoin.mockResolvedValue(undefined);
});

/*
 * "LEAVE ON THIS PHONE" (VIDLIST-1 PR b; REVIEW-3P 31C-F1; OVERWATCH on #2708
 * Q1 A). A coach who joined forgets only their own join; nothing is closed,
 * advanced or written anywhere else. The starter is refused.
 */
describe('leave on this phone (VIDLIST-1 PR b)', () => {
  test('a coach who joined forgets only their own join, in their gym, and nothing is closed', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-joiner' }));

    const response = await POST(jsonRequest({ action: 'leave', recording_session_id: 'rs-1' }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true, recording_session_id: 'rs-1', state: 'open', left: true });
    expect(mockGetSession).toHaveBeenCalledWith('org-a', 'rs-1');
    expect(mockForgetJoin).toHaveBeenCalledTimes(1);
    expect(mockForgetJoin).toHaveBeenCalledWith({ organizationId: 'org-a', recordingSessionId: 'rs-1', accountId: 'acct-joiner' });
    expect(mockClose).not.toHaveBeenCalled();
    expect(mockAdvance).not.toHaveBeenCalled();
    expect(mockRecordJoin).not.toHaveBeenCalled();
  });

  test('an organization admin who joined may leave too (the gate is unchanged)', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin', { accountId: 'acct-admin' }));
    const response = await POST(jsonRequest({ action: 'leave', recording_session_id: 'rs-1' }));
    expect(response.status).toBe(200);
    expect(mockForgetJoin).toHaveBeenCalledWith({ organizationId: 'org-a', recordingSessionId: 'rs-1', accountId: 'acct-admin' });
  });

  test('a session finished on another phone can still be left, and its state is told as it is', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-joiner' }));
    mockGetSession.mockResolvedValueOnce({ ...SESSION, state: 'closed' as never });
    const response = await POST(jsonRequest({ action: 'leave', recording_session_id: 'rs-1' }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(expect.objectContaining({ state: 'closed', left: true }));
  });

  test('the coach who started the session is refused, and nothing is forgotten (Q1 A)', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach' }));

    const response = await POST(jsonRequest({ action: 'leave', recording_session_id: 'rs-1' }));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual(expect.objectContaining({ error: 'You started this session. Finish session ends it.' }));
    expect(mockForgetJoin).not.toHaveBeenCalled();
    expect(mockClose).not.toHaveBeenCalled();
  });

  test('a session not in the caller\'s gym is the same hidden 404, and nothing is forgotten', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-joiner', organizationId: 'org-b' }));
    mockGetSession.mockResolvedValueOnce(null);

    const response = await POST(jsonRequest({ action: 'leave', recording_session_id: 'rs-1' }));

    expect(response.status).toBe(404);
    expect(mockGetSession).toHaveBeenCalledWith('org-b', 'rs-1');
    expect(mockForgetJoin).not.toHaveBeenCalled();
  });

  test('no recording_session_id is refused before any read', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-joiner' }));
    const response = await POST(jsonRequest({ action: 'leave' }));
    expect(response.status).toBe(400);
    expect(mockGetSession).not.toHaveBeenCalled();
    expect(mockForgetJoin).not.toHaveBeenCalled();
  });

  test.each(['athlete', 'parent', 'board', 'platform_owner', 'volunteer', 'staff'])(
    '%s is refused a leave as before, and nothing is read or forgotten',
    async (role) => {
      mockRequirePrincipal.mockResolvedValueOnce(principal(role, { accountId: 'acct-joiner' }));
      const response = await POST(jsonRequest({ action: 'leave', recording_session_id: 'rs-1' }));
      expect(response.status).toBe(403);
      expect(mockGetSession).not.toHaveBeenCalled();
      expect(mockForgetJoin).not.toHaveBeenCalled();
    },
  );

  test('a failed forget is an error, never a "left" answer', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-joiner' }));
    mockForgetJoin.mockRejectedValueOnce(Object.assign(new Error('down'), { code: '40P01' }));
    const errorLog = jest.spyOn(console, 'error').mockImplementation(() => {});
    const response = await POST(jsonRequest({ action: 'leave', recording_session_id: 'rs-1' }));
    errorLog.mockRestore();
    expect(response.status).toBeGreaterThanOrEqual(400);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.left).toBeUndefined();
  });
});

describe('who may reach the recording session', () => {
  /*
   * THE SAME ROLES AS UPLOAD, deliberately. Files produced here go through
   * /api/pilot/video/upload, which admits organization_admin and coach. A
   * narrower gate would let someone start a session and then be refused the
   * upload of the footage they just shot.
   */
  test('a coach and an organization admin may both start a session', async () => {
    for (const role of ['coach', 'organization_admin']) {
      mockRequirePrincipal.mockResolvedValueOnce(principal(role));
      const response = await POST(jsonRequest({ action: 'create', training_context: 'heavy_bag' }));
      expect(response.status).toBe(200);
    }
    expect(mockCreate).toHaveBeenCalledTimes(2);
  });

  test('everyone else is refused and no session is created', async () => {
    for (const role of ['athlete', 'parent', 'board', 'platform_owner']) {
      mockRequirePrincipal.mockResolvedValueOnce(principal(role));
      const response = await POST(jsonRequest({ action: 'create', training_context: 'heavy_bag' }));
      expect(response.status).toBe(403);
    }
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test('the same gate applies to reading a session, not only to writing one', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('athlete'));
    const response = await GET(getRequest('?recording_session_id=rs-1'));
    expect(response.status).toBe(403);
    expect(mockGetSession).not.toHaveBeenCalled();
  });
});

describe('the join code is correlation, not authorization', () => {
  /*
   * This is the property the whole design rests on. A code says WHICH session
   * a device means. It never says the device MAY join: the lookup is scoped to
   * the caller's own organization, so a code read aloud in one gym cannot
   * reach another gym's session even if the characters match.
   */
  test('a code is only ever matched within the caller own organization', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { organizationId: 'org-b' }));

    await POST(jsonRequest({ action: 'join', join_code: 'H7K2QP' }));

    expect(mockFindByCode).toHaveBeenCalledWith('org-b', 'H7K2QP');
  });

  test('a code that matches no open session in this organization is a 404', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    mockFindByCode.mockResolvedValueOnce(null);

    const response = await POST(jsonRequest({ action: 'join', join_code: 'NOPE12' }));

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: 'Not found' });
  });

  test('joining returns the current take, so the device knows what to record against', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));

    const response = await POST(jsonRequest({ action: 'join', join_code: 'H7K2QP' }));

    await expect(response.json()).resolves.toEqual(
      expect.objectContaining({
        ok: true,
        session: expect.objectContaining({
          recording_session_id: 'rs-1',
          current_take: expect.objectContaining({ capture_take_id: 'take-1', take_number: 1 }),
        }),
      }),
    );
  });
});

describe('validation', () => {
  test.each([
    ['no action', {}],
    ['an unsupported action', { action: 'delete' }],
    ['a create with no training context', { action: 'create' }],
    ['a create with an invented training context', { action: 'create', training_context: 'juggling' }],
    ['a join with no code', { action: 'join', join_code: '   ' }],
    ['advancing with no session id', { action: 'advance_take' }],
  ])('%s is a 400 and writes nothing', async (_label, body) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));

    const response = await POST(jsonRequest(body));

    expect(response.status).toBe(400);
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockAdvance).not.toHaveBeenCalled();
  });
});

describe('takes advance without rejoining', () => {
  /*
   * Coaches do not re-enter the code between punches. Devices join the
   * SESSION; takes advance inside it. Making them rejoin per jab would make
   * the code a per-rep ceremony and nobody would use the tool.
   */
  test('the next take is opened against the existing session', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));

    const response = await POST(jsonRequest({ action: 'advance_take', recording_session_id: 'rs-1' }));

    expect(response.status).toBe(200);
    expect(mockAdvance).toHaveBeenCalledWith({ organizationId: 'org-a', recordingSessionId: 'rs-1', shownTakeId: undefined });
    await expect(response.json()).resolves.toEqual(
      expect.objectContaining({
        session: expect.objectContaining({
          current_take: expect.objectContaining({ take_number: 2 }),
        }),
      }),
    );
  });

  test('FILMCAP-1 11E-F5: the take the screen showed is passed on', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));

    const response = await POST(jsonRequest({ action: 'advance_take', recording_session_id: 'rs-1', capture_take_id: ' take-1 ' }));

    expect(response.status).toBe(200);
    expect(mockAdvance).toHaveBeenCalledWith({ organizationId: 'org-a', recordingSessionId: 'rs-1', shownTakeId: 'take-1' });
    expect((await response.json()).moved_on_elsewhere).toBeUndefined();
  });

  test('FILMCAP-1 11E-F5: a session that already moved on answers with the open take and says so', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    mockAdvance.mockResolvedValueOnce({ take: { ...TAKE, captureTakeId: 'take-2', takeNumber: 2 }, movedOnElsewhere: true });

    const response = await POST(jsonRequest({ action: 'advance_take', recording_session_id: 'rs-1', capture_take_id: 'take-1' }));

    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.moved_on_elsewhere).toBe(true);
    expect(payload.session.current_take).toEqual(expect.objectContaining({ take_number: 2 }));
  });

  test('a session belonging to another organization is not found, not forbidden', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    mockGetSession.mockResolvedValueOnce(null);

    const response = await POST(jsonRequest({ action: 'advance_take', recording_session_id: 'rs-elsewhere' }));

    expect(response.status).toBe(404);
    expect(mockAdvance).not.toHaveBeenCalled();
  });

  test('closing a session is scoped to the caller organization', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin'));

    const response = await POST(jsonRequest({ action: 'close', recording_session_id: 'rs-1' }));

    expect(response.status).toBe(200);
    expect(mockClose).toHaveBeenCalledWith({ organizationId: 'org-a', recordingSessionId: 'rs-1' });
  });
});

describe('reading the session state', () => {
  test('lists the angles recorded against the current take', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    mockListFiles.mockResolvedValueOnce([
      {
        videoSessionId: 'vs-1',
        cameraViewId: 'view-1',
        cameraView: 'front',
        uploadedByAccountId: 'acct-coach',
        status: 'quarantined',
        recordedAt: null,
        createdAt: '2026-09-23T10:02:00Z',
      },
    ]);

    const response = await GET(getRequest('?recording_session_id=rs-1'));

    expect(response.status).toBe(200);
    expect(mockListFiles).toHaveBeenCalledWith('org-a', 'take-1');
    const payload = (await response.json()) as { session: { current_take: { files: unknown[] } } };
    expect(payload.session.current_take.files).toHaveLength(1);
  });

  test('a missing recording_session_id is a 400, not an unbounded read', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));

    const response = await GET(getRequest());

    expect(response.status).toBe(400);
    expect(mockGetSession).not.toHaveBeenCalled();
  });
});

// VIDSTATE-1 (11E-F3): a join is remembered so a reload puts the phone back
// in the session it joined. Who may join is exactly as before.
describe('a join is remembered for the reload (VIDSTATE-1)', () => {
  test('a coach who joins by code has that join recorded, for the session the lookup found, in the caller\'s gym', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-joiner', organizationId: 'org-a' }));

    const response = await POST(jsonRequest({ action: 'join', join_code: 'H7K2QP' }));

    expect(response.status).toBe(200);
    expect(mockRecordJoin).toHaveBeenCalledTimes(1);
    expect(mockRecordJoin).toHaveBeenCalledWith({ organizationId: 'org-a', recordingSessionId: 'rs-1', accountId: 'acct-joiner' });
  });

  test('the join answer says joined: true for another coach\'s session and false for the caller\'s own (VIDLIST-1 PR b)', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-joiner' }));
    const other = await POST(jsonRequest({ action: 'join', join_code: 'H7K2QP' }));
    expect(((await other.json()) as { session: { joined: boolean } }).session.joined).toBe(true);

    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach' }));
    const own = await POST(jsonRequest({ action: 'join', join_code: 'H7K2QP' }));
    expect(((await own.json()) as { session: { joined: boolean } }).session.joined).toBe(false);
  });

  test('a code that matches nothing in this gym records nothing (same 404 as before)', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { organizationId: 'org-b' }));
    mockFindByCode.mockResolvedValueOnce(null);

    const response = await POST(jsonRequest({ action: 'join', join_code: 'H7K2QP' }));

    expect(response.status).toBe(404);
    expect(mockRecordJoin).not.toHaveBeenCalled();
  });

  test.each(['athlete', 'parent', 'board', 'platform_owner'])('%s is refused a join as before, and nothing is recorded', async (role) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal(role));

    const response = await POST(jsonRequest({ action: 'join', join_code: 'H7K2QP' }));

    expect(response.status).toBe(403);
    expect(mockFindByCode).not.toHaveBeenCalled();
    expect(mockRecordJoin).not.toHaveBeenCalled();
  });

  test('a join whose record could not be written still joins (the record grants nothing)', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    mockRecordJoin.mockResolvedValueOnce(false);

    const response = await POST(jsonRequest({ action: 'join', join_code: 'H7K2QP' }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(expect.objectContaining({ ok: true }));
  });

  test('create, advance and close record no join', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('coach'));
    await POST(jsonRequest({ action: 'create', training_context: 'heavy_bag' }));
    await POST(jsonRequest({ action: 'advance_take', recording_session_id: 'rs-1' }));
    await POST(jsonRequest({ action: 'close', recording_session_id: 'rs-1' }));
    expect(mockRecordJoin).not.toHaveBeenCalled();
  });

  // GO condition 2: a coach who has left the gym (now another role, or signed
  // in to another gym) is not put back: the role check refuses first, and the
  // read is scoped to the principal's own gym.
  test.each(['athlete', 'parent', 'board', 'platform_owner'])('?mine=1 for a former coach now %s is refused and reads nothing', async (role) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal(role));
    const response = await GET(getRequest('?mine=1'));
    expect(response.status).toBe(403);
    expect(mockFindMine).not.toHaveBeenCalled();
  });

  test('?mine=1 for a coach now in another gym reads only that gym', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-joiner', organizationId: 'org-new' }));
    mockFindMine.mockResolvedValueOnce(null);
    const response = await GET(getRequest('?mine=1'));
    expect(response.status).toBe(200);
    expect(mockFindMine).toHaveBeenCalledWith('org-new', 'acct-joiner');
  });
});

describe('a reload asks for the caller own open session (TEACH-04)', () => {
  test('returns the session, its join code and its open take, looked up by the caller account and organization', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-me', organizationId: 'org-a' }));
    mockFindMine.mockResolvedValueOnce(SESSION);

    const response = await GET(getRequest('?mine=1'));

    expect(response.status).toBe(200);
    // Both ids come from the signed-in principal, never from the request.
    expect(mockFindMine).toHaveBeenCalledWith('org-a', 'acct-me');
    const payload = (await response.json()) as {
      session: { join_code: string; recording_session_id: string; current_take: { capture_take_id: string } };
    };
    expect(payload.session.join_code).toBe('H7K2QP');
    expect(payload.session.recording_session_id).toBe('rs-1');
    expect(payload.session.current_take.capture_take_id).toBe('take-1');
    // It never reads some other session by an id the caller supplied.
    expect(mockGetSession).not.toHaveBeenCalled();
  });

  test('says joined: false for a session the caller started, joined: true for one another coach started (VIDSTATE-1)', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach' }));
    mockFindMine.mockResolvedValueOnce(SESSION);
    const own = (await (await GET(getRequest('?mine=1'))).json()) as { session: { joined: boolean } };
    expect(own.session.joined).toBe(false);

    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-joiner' }));
    mockFindMine.mockResolvedValueOnce(SESSION);
    const joined = (await (await GET(getRequest('?mine=1'))).json()) as { session: { joined: boolean } };
    expect(joined.session.joined).toBe(true);
  });

  test('the other reads carry no joined field (only the reload lookup asks whose it is)', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-joiner' }));
    const byId = (await (await GET(getRequest('?recording_session_id=rs-1'))).json()) as { session: Record<string, unknown> };
    expect(byId.session).not.toHaveProperty('joined');
  });

  test('nothing open is a 200 with no session, not a 404', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    mockFindMine.mockResolvedValueOnce(null);

    const response = await GET(getRequest('?mine=1'));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, session: null });
  });

  test('the same roles as the rest of the route, and nothing is read for anyone else', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('athlete'));

    const response = await GET(getRequest('?mine=1'));

    expect(response.status).toBe(403);
    expect(mockFindMine).not.toHaveBeenCalled();
  });

  test('only mine=1 asks for it; any other value falls through to the id check', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));

    const response = await GET(getRequest('?mine=0'));

    expect(response.status).toBe(400);
    expect(mockFindMine).not.toHaveBeenCalled();
  });
});

/*
 * WHICH CONTEXTS CAPTURE ACCEPTS.
 *
 * These tests kept mitts and sparring out "until a participant model can name
 * everyone in a take", and said changing them "should be a deliberate act".
 * This is that act, on the owner's word: OD-2026-11-21-004, TS-Q1, "A: Open
 * mitts and sparring capture now (Recommended)". Teaching footage names
 * nobody (TS-ANON-01), and each person in a take is labelled on their own
 * events (OD-2026-10-03-006). 'other' stays refused by the SERVER, not only
 * left out of the form.
 */
describe('which contexts capture accepts (OD-2026-11-21-004, TS-Q1 A: mitts and sparring open)', () => {
  test.each(['other', 'shadow_sparring', ''])('a %p session is refused and nothing is created', async (context) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));

    const response = await POST(jsonRequest({ action: 'create', training_context: context }));

    expect(response.status).toBe(400);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test.each(['shadowboxing', 'heavy_bag', 'mitts', 'sparring'])('a %s session is allowed', async (context) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));

    const response = await POST(
      jsonRequest({ action: 'create', training_context: context }),
    );

    expect(response.status).toBe(200);
    expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ trainingContext: context }));
  });

  test('TS-ANON-01 -- filming to teach the recognizer is never blocked', async () => {
    /*
     * OWNER RULING. This footage is training data for a recognizer, not a
     * record about the person in frame, so nothing about a participant may
     * stand between a coach and the camera. A session starts with nobody
     * named at all.
     *
     * Nothing about a participant is asked for, accepted, or written.
     */
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));

    const response = await POST(jsonRequest({ action: 'create', training_context: 'heavy_bag' }));

    expect(response.status).toBe(200);
    expect(mockCreate).toHaveBeenCalled();

    const raw = JSON.stringify(await response.json());
    expect(raw).not.toContain('athlete');
  });

  test('NEGATIVE CONTROL -- naming an athlete is REFUSED, not quietly ignored', async () => {
    /*
     * THE SIDE DOOR THIS CLOSES. When clearance was deleted the capture screen
     * stopped sending an athlete, but this route went on ACCEPTING one -- so
     * the invariant held on the surface and not on the server, and a direct
     * caller could still attach a person to teaching footage.
     *
     * Refused rather than ignored: a request carrying an athlete was written
     * against a rule that no longer holds, and silently dropping it would
     * leave the caller believing the footage had been attributed.
     */
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));

    const response = await POST(
      jsonRequest({ action: 'create', training_context: 'heavy_bag', athlete_id: 'ath-1' }),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: expect.stringMatching(/names nobody/i),
    });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test('the refusal says which contexts work, so a coach is not left guessing', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));

    const response = await POST(jsonRequest({ action: 'create', training_context: 'other' }));

    const payload = (await response.json()) as { error: string };
    expect(payload.error).toBe(
      'Unsupported training_context: capture accepts shadowboxing, heavy_bag, mitts, sparring',
    );
  });

  test('a sparring session still names nobody: an athlete is refused there too (TS-ANON-01)', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));

    const response = await POST(
      jsonRequest({ action: 'create', training_context: 'sparring', athlete_id: 'ath-1' }),
    );

    expect(response.status).toBe(400);
    // Refused for naming someone, not for the context.
    expect(await response.json()).toMatchObject({ error: expect.stringMatching(/names nobody/i) });
    expect(mockCreate).not.toHaveBeenCalled();
  });
});

describe('the take marks (PUNCH-1 1c): who is in frame, the adults-only confirmation, how each file was filmed', () => {
  const FILE = {
    videoSessionId: 'vid-1',
    cameraViewId: 'view-1',
    cameraView: 'by the ropes',
    uploadedByAccountId: 'acct-coach',
    status: 'quarantined',
    recordedAt: null,
    createdAt: '2026-09-23T10:01:00Z',
  };
  const BOXER_A = { boxerGroupId: 'g-a', label: 'Boxer A' };
  const BOXER_B = { boxerGroupId: 'g-b', label: 'Boxer B' };
  // What the coach's screen showed before the change, as the screen sends it.
  const SHOWN = { fighter_1: null, fighter_2: null, adults_only_confirmed: false };
  // Every field set and no two alike, so a crossed wire shows (1c review B).
  const MARKS = { captureTakeId: 'take-1', fighter1: BOXER_A, fighter2: BOXER_B, adultsOnlyConfirmedAt: '2026-09-23T10:02:00.000Z' };
  const FACTS = {
    videoSessionId: 'vid-1',
    cameraAngle: 'front_45' as const,
    cameraHeight: 'chest' as const,
    frameWidthPx: 1080,
    frameHeightPx: 1920,
    syncCueMs: 2500,
  };

  test('before the migration is applied the payload is today\'s, with marks_available false', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    mockListFiles.mockResolvedValueOnce([FILE]);
    const response = await GET(getRequest('?recording_session_id=rs-1'));
    expect(response.status).toBe(200);
    const { session } = (await response.json()) as { session: Record<string, unknown> & { current_take: Record<string, unknown> } };
    expect(session.marks_available).toBe(false);
    expect(session.current_take).not.toHaveProperty('marks');
    expect(session.current_take.files).toEqual([FILE]);
  });

  test('after it is applied the payload carries the take\'s marks and each file\'s facts, read for this gym only', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    mockListFiles.mockResolvedValueOnce([FILE]);
    mockReadMarks.mockResolvedValueOnce(new Map([['take-1', MARKS]]));
    mockReadFacts.mockResolvedValueOnce(new Map([['vid-1', FACTS]]));
    const response = await GET(getRequest('?recording_session_id=rs-1'));
    const { session } = (await response.json()) as { session: Record<string, unknown> & { current_take: Record<string, unknown> } };
    expect(mockReadMarks).toHaveBeenCalledWith('org-a', ['take-1']);
    expect(mockReadFacts).toHaveBeenCalledWith('org-a', ['vid-1']);
    expect(session.marks_available).toBe(true);
    expect(session.current_take.marks).toEqual({ fighter1: BOXER_A, fighter2: BOXER_B, adultsOnlyConfirmedAt: '2026-09-23T10:02:00.000Z' });
    expect(session.current_take.files).toEqual([
      { ...FILE, cameraAngle: 'front_45', cameraHeight: 'chest', frameWidthPx: 1080, frameHeightPx: 1920, syncCueMs: 2500 },
    ]);
  });

  test('an unmarked take reads as not marked: no boxer, not confirmed, every file fact null', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    mockListFiles.mockResolvedValueOnce([FILE]);
    mockReadMarks.mockResolvedValueOnce(new Map());
    mockReadFacts.mockResolvedValueOnce(new Map());
    const { session } = (await (await GET(getRequest('?recording_session_id=rs-1'))).json()) as {
      session: { marks_available: boolean; current_take: { marks: unknown; files: unknown[] } };
    };
    expect(session.marks_available).toBe(true);
    expect(session.current_take.marks).toEqual({ fighter1: null, fighter2: null, adultsOnlyConfirmedAt: null });
    expect(session.current_take.files).toEqual([
      { ...FILE, cameraAngle: null, cameraHeight: null, frameWidthPx: null, frameHeightPx: null, syncCueMs: null },
    ]);
  });

  test('the next take copies nothing from the one before (Q2 A): advancing writes no marks', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    mockReadMarks.mockResolvedValueOnce(new Map());
    mockReadFacts.mockResolvedValueOnce(new Map());
    const response = await POST(jsonRequest({ action: 'advance_take', recording_session_id: 'rs-1' }));
    expect(response.status).toBe(200);
    expect(mockSetMarks).not.toHaveBeenCalled();
    expect(mockSetFileMarks).not.toHaveBeenCalled();
    expect(mockReadMarks).toHaveBeenCalledWith('org-a', ['take-2']);
  });

  test('set_take_marks writes all three for the caller\'s gym and answers the marks', async () => {
    const coach = principal('coach');
    mockRequirePrincipal.mockResolvedValueOnce(coach);
    mockSetMarks.mockResolvedValueOnce(MARKS);
    // The screen showed B then A, not confirmed; the coach sets A then B, confirmed. No two values alike.
    const response = await POST(
      jsonRequest({
        action: 'set_take_marks',
        capture_take_id: 'take-1',
        fighter_1: 'g-a',
        fighter_2: 'g-b',
        adults_only: true,
        shown: { fighter_1: 'g-b', fighter_2: 'g-a', adults_only_confirmed: false },
      }),
    );
    expect(response.status).toBe(200);
    expect(mockSetMarks).toHaveBeenCalledTimes(1);
    expect(mockSetMarks.mock.calls[0][0]).toStrictEqual({
      principal: coach,
      captureTakeId: 'take-1',
      fighter1BoxerGroupId: 'g-a',
      fighter2BoxerGroupId: 'g-b',
      adultsOnly: true,
      shown: { fighter1BoxerGroupId: 'g-b', fighter2BoxerGroupId: 'g-a', adultsOnlyConfirmed: false },
    });
    expect(await response.json()).toEqual({
      ok: true,
      capture_take_id: 'take-1',
      marks: { fighter1: BOXER_A, fighter2: BOXER_B, adultsOnlyConfirmedAt: '2026-09-23T10:02:00.000Z' },
    });
    // A take is marked by its own id, in a closed session as well: no session lookup gates it.
    expect(mockGetSession).not.toHaveBeenCalled();
  });

  test.each([
    ['no screen state', undefined],
    ['a list', []],
    ['a string', 'A and B'],
  ])('set_take_marks with %s for what the screen showed passes it on as missing, for the module to refuse', async (_label, shown) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    mockSetMarks.mockRejectedValueOnce(new ValidationError('Saving take marks needs the marks the screen showed'));
    const response = await POST(
      jsonRequest({ action: 'set_take_marks', capture_take_id: 'take-1', fighter_1: null, fighter_2: null, adults_only: false, shown }),
    );
    expect(response.status).toBe(400);
    expect(mockSetMarks.mock.calls[0][0].shown).toBeUndefined();
  });

  test('set_take_marks over marks changed on another screen is a 409 the coach can read', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    mockSetMarks.mockRejectedValueOnce(new ConflictError('These marks were changed on another screen. Reload them and try again.'));
    const response = await POST(
      jsonRequest({ action: 'set_take_marks', capture_take_id: 'take-1', fighter_1: null, fighter_2: null, adults_only: true, shown: SHOWN }),
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'These marks were changed on another screen. Reload them and try again.' });
  });

  test('set_file_marks changes only the fields sent; null clears one', async () => {
    const coach = principal('organization_admin');
    mockRequirePrincipal.mockResolvedValueOnce(coach);
    mockSetFileMarks.mockResolvedValueOnce({ ...FACTS, cameraAngle: null, syncCueMs: 1500 });
    const response = await POST(jsonRequest({ action: 'set_file_marks', video_session_id: 'vid-1', camera_angle: null, sync_cue_ms: 1500 }));
    expect(response.status).toBe(200);
    // Strict: a field not sent must be absent, not undefined (toHaveBeenCalledWith cannot tell; 1c review B).
    expect(mockSetFileMarks.mock.calls[0][0]).toStrictEqual({ principal: coach, videoSessionId: 'vid-1', changes: { cameraAngle: null, syncCueMs: 1500 } });
    expect(await response.json()).toEqual({ ok: true, file: { ...FACTS, cameraAngle: null, syncCueMs: 1500 } });
  });

  test.each([
    ['set_take_marks', { capture_take_id: 'take-1', fighter_1: null, fighter_2: null, adults_only: false }],
    ['set_file_marks', { video_session_id: 'vid-1', camera_angle: 'side' }],
  ])('%s before the migration is applied is a 409 that says why, never a 500', async (action, fields) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    // Only the write this action makes is queued: a queued answer left unused would leak into the next test.
    if (action === 'set_take_marks') mockSetMarks.mockResolvedValueOnce('not_applied');
    else mockSetFileMarks.mockResolvedValueOnce('not_applied');
    const response = await POST(jsonRequest({ action, ...fields }));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'Take marks are not available until the database is updated' });
  });

  test.each([
    ['set_take_marks', { capture_take_id: 'take-other-gym', fighter_1: null, fighter_2: null, adults_only: false }],
    ['set_file_marks', { video_session_id: 'vid-other-gym', camera_angle: 'side' }],
  ])("%s on another gym's take or file is the same 404 as one that does not exist", async (action, fields) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    if (action === 'set_take_marks') mockSetMarks.mockRejectedValueOnce(new NotFoundError('Not found'));
    else mockSetFileMarks.mockRejectedValueOnce(new NotFoundError('Not found'));
    const response = await POST(jsonRequest({ action, ...fields }));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'Not found' });
  });

  test('a rule the module refuses (Fighter 2 without Fighter 1, a sync cue at 0) is a 400 with its sentence', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    mockSetFileMarks.mockRejectedValueOnce(new ValidationError('The sync cue is a time after the start of the file'));
    const response = await POST(jsonRequest({ action: 'set_file_marks', video_session_id: 'vid-1', sync_cue_ms: 0 }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'The sync cue is a time after the start of the file' });
  });

  test.each([
    ['set_take_marks', { capture_take_id: 'take-1', fighter_1: null, fighter_2: null, adults_only: false, fighter_1_name: 'someone' }, 'fighter_1_name'],
    ['set_take_marks', { capture_take_id: 'take-1', fighter_1: null, fighter_2: null, adults_only: false, athlete_id: 'a-1' }, 'athlete_id'],
    ['set_file_marks', { video_session_id: 'vid-1', frame_width_px: 1920 }, 'frame_width_px'],
    ['set_file_marks', { video_session_id: 'vid-1', camera_view: 'by the ropes' }, 'camera_view'],
    ['set_take_marks', { capture_take_id: 'take-1', fighter_1: null, fighter_2: null, adults_only: false, organization_id: 'org-b' }, 'organization_id'],
    ['set_file_marks', { video_session_id: 'vid-1', camera_angle: 'side', organization_id: 'org-b' }, 'organization_id'],
    ['set_file_marks', { video_session_id: 'vid-1', capture_take_id: 'take-1' }, 'capture_take_id'],
    [
      'set_take_marks',
      { capture_take_id: 'take-1', fighter_1: null, fighter_2: null, adults_only: false, shown: { ...SHOWN, fighter_1_name: 'someone' } },
      'shown.fighter_1_name',
    ],
  ])('%s refuses a field it does not take (%#), and writes nothing', async (action, fields, field) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    const response = await POST(jsonRequest({ action, ...fields }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: `Unsupported field: ${field}` });
    expect(mockSetMarks).not.toHaveBeenCalled();
    expect(mockSetFileMarks).not.toHaveBeenCalled();
  });

  test.each([
    ['set_take_marks', 'Missing capture_take_id'],
    ['set_file_marks', 'Missing video_session_id'],
  ])('%s without its id is a 400', async (action, message) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    const response = await POST(jsonRequest({ action }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: message });
  });

  test.each(['athlete', 'parent', 'board', 'platform_owner'])('a %s cannot write marks: the route\'s gate, unchanged', async (role) => {
    for (const body of [
      { action: 'set_take_marks', capture_take_id: 'take-1', fighter_1: null, fighter_2: null, adults_only: false },
      { action: 'set_file_marks', video_session_id: 'vid-1', camera_angle: 'side' },
    ]) {
      mockRequirePrincipal.mockResolvedValueOnce(principal(role));
      expect((await POST(jsonRequest(body))).status).toBe(403);
    }
    expect(mockSetMarks).not.toHaveBeenCalled();
    expect(mockSetFileMarks).not.toHaveBeenCalled();
  });
});

/*
 * 1c reviews A and B: what the route hands the module, exactly, and a payload
 * that a marks read can never turn into a 500.
 */
describe('the take marks: what reaches the module, and reads that fail', () => {
  test('values are passed on as sent, for the module to refuse: "false" as text, and a missing Fighter 1', async () => {
    const coach = principal('coach');
    mockRequirePrincipal.mockResolvedValueOnce(coach);
    mockSetMarks.mockRejectedValueOnce(new ValidationError('Adults only is yes or not confirmed'));
    const response = await POST(
      jsonRequest({ action: 'set_take_marks', capture_take_id: 'take-1', fighter_2: null, adults_only: 'false', shown: { fighter_1: 'g-a', fighter_2: null, adults_only_confirmed: false } }),
    );
    expect(response.status).toBe(400);
    expect(mockSetMarks.mock.calls[0][0]).toStrictEqual({
      principal: coach,
      captureTakeId: 'take-1',
      fighter1BoxerGroupId: undefined,
      fighter2BoxerGroupId: null,
      adultsOnly: 'false',
      shown: { fighter1BoxerGroupId: 'g-a', fighter2BoxerGroupId: null, adultsOnlyConfirmed: false },
    });
  });

  test('set_file_marks with one field sends the module that field alone', async () => {
    const coach = principal('coach');
    mockRequirePrincipal.mockResolvedValueOnce(coach);
    mockSetFileMarks.mockResolvedValueOnce({
      videoSessionId: 'vid-1', cameraAngle: null, cameraHeight: null, frameWidthPx: null, frameHeightPx: null, syncCueMs: 900,
    });
    expect((await POST(jsonRequest({ action: 'set_file_marks', video_session_id: 'vid-1', sync_cue_ms: 900 }))).status).toBe(200);
    expect(mockSetFileMarks.mock.calls[0][0]).toStrictEqual({ principal: coach, videoSessionId: 'vid-1', changes: { syncCueMs: 900 } });
  });

  test('a refusal names at most three unknown fields, each cut to 40 characters', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    const long = 'x'.repeat(60);
    const response = await POST(jsonRequest({ action: 'set_file_marks', video_session_id: 'vid-1', a: 1, b: 2, c: 3, d: 4, [long]: 5 }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'Unsupported field: a, b, c and 2 more' });
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    const one = await POST(jsonRequest({ action: 'set_file_marks', video_session_id: 'vid-1', [long]: 5 }));
    expect(await one.json()).toEqual({ error: `Unsupported field: ${'x'.repeat(40)}` });
  });

  // Queued one-shot answers outlive clearAllMocks, and a read this route skips would leave one behind.
  beforeEach(() => {
    mockReadMarks.mockReset();
    mockReadFacts.mockReset();
    mockReadMarks.mockResolvedValue('not_applied');
    mockReadFacts.mockResolvedValue('not_applied');
  });

  test.each([
    ['take marks not applied (the file facts are then not read)', 'not_applied', null],
    ['take marks read, file facts not applied', new Map(), 'not_applied'],
  ] as const)('marks_available is false when only one reader has the migration: %s', async (_label, marks, facts) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    mockListFiles.mockResolvedValueOnce([]);
    mockReadMarks.mockResolvedValueOnce(marks as never);
    if (facts !== null) mockReadFacts.mockResolvedValueOnce(facts as never);
    else mockReadFacts.mockResolvedValue(new Map());
    const { session } = (await (await GET(getRequest('?recording_session_id=rs-1'))).json()) as {
      session: { marks_available: boolean; current_take: Record<string, unknown> };
    };
    expect(session.marks_available).toBe(false);
    expect(session.current_take).not.toHaveProperty('marks');
  });

  test.each([
    ['create', () => POST(jsonRequest({ action: 'create', training_context: 'heavy_bag' }))],
    ['join', () => POST(jsonRequest({ action: 'join', join_code: 'H7K2QP' }))],
    ['advance_take', () => POST(jsonRequest({ action: 'advance_take', recording_session_id: 'rs-1' }))],
    ['a reload (mine=1)', () => GET(getRequest('?mine=1'))],
  ])('before the migration, %s answers marks_available false and no marks', async (_label, call) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    mockFindMine.mockResolvedValueOnce(SESSION);
    const response = await call();
    expect(response.status).toBe(200);
    const { session } = (await response.json()) as { session: { marks_available: boolean; current_take: Record<string, unknown> } };
    expect(session.marks_available).toBe(false);
    expect(session.current_take).not.toHaveProperty('marks');
  });

  test.each([
    ['the take marks read', 'marks'],
    ['the file facts read', 'facts'],
  ])('%s failing for another reason still answers a committed create: logged, and no marks', async (_label, which) => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
      const lost = Object.assign(new Error('connection lost'), { code: '08006' });
      if (which === 'marks') mockReadMarks.mockRejectedValueOnce(lost);
      else {
        mockReadMarks.mockResolvedValueOnce(new Map());
        mockReadFacts.mockRejectedValueOnce(lost);
      }
      const response = await POST(jsonRequest({ action: 'create', training_context: 'heavy_bag' }));
      expect(response.status).toBe(200);
      const { session } = (await response.json()) as { session: { marks_available: boolean; join_code: string; current_take: Record<string, unknown> } };
      expect(session.join_code).toBe('H7K2QP');
      expect(session.marks_available).toBe(false);
      expect(session.current_take).not.toHaveProperty('marks');
      expect(warn).toHaveBeenCalledWith('capture-session marks read failed', { code: '08006' });
    } finally {
      warn.mockRestore();
    }
  });
});

describe('WRONGREC-1 PR c: the capture screen asks for an open take (OVERWATCH Q1 A)', () => {
  const body = (extra: Record<string, unknown>) =>
    jsonRequest({
      action: 'set_take_marks',
      capture_take_id: 'take-1',
      fighter_1: 'g-a',
      fighter_2: null,
      adults_only: false,
      shown: { fighter_1: null, fighter_2: null, adults_only_confirmed: false },
      ...extra,
    });
  const MARKED = { captureTakeId: 'take-1', fighter1: null, fighter2: null, adultsOnlyConfirmedAt: null };

  test('WRONGREC-1 PR c open_take_only: true reaches the module as requireOpenTake', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    mockSetMarks.mockResolvedValueOnce(MARKED);
    const response = await POST(body({ open_take_only: true }));
    expect(response.status).toBe(200);
    expect(mockSetMarks.mock.calls[0][0]).toMatchObject({ captureTakeId: 'take-1', requireOpenTake: true });
  });

  test.each([['absent', undefined], ['the string "true"', 'true'], ['false', false]])(
    'WRONGREC-1 PR c open_take_only %s passes no requireOpenTake, so a closed take is marked as before',
    async (_label, value) => {
      mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
      mockSetMarks.mockResolvedValueOnce(MARKED);
      const response = await POST(body(value === undefined ? {} : { open_take_only: value }));
      expect(response.status).toBe(200);
      expect(mockSetMarks.mock.calls[0][0]).not.toHaveProperty('requireOpenTake');
    },
  );

  test('WRONGREC-1 PR c a closed take refused by the module answers 409 with its code and words', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    const words = 'That take has closed, so these marks were not saved. The screen now shows the current take.';
    mockSetMarks.mockRejectedValueOnce(new ConflictError(words, 'TAKE_CLOSED'));
    const response = await POST(body({ open_take_only: true }));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: words, code: 'TAKE_CLOSED' });
  });
});
