import { NextRequest } from 'next/server';

import { query } from '@/src/server/pilot/db';
import { requirePrincipal } from '@/src/server/pilot/http';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { readFileFacts, readTakeMarks } from '@/src/server/pilot/teachShadow/takeMarks';

import { GET } from './route';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/db', () => ({ query: jest.fn(), queryOne: jest.fn() }));

// The take marks are read through takeMarks.ts (PUNCH-1, PR 2b); its own suites
// and 1c's real-database suite cover the reads. Unless a test says otherwise,
// the migration is not applied. The list's skip-on-failure wrapper is the real one.
jest.mock('@/src/server/pilot/teachShadow/takeMarks', () => ({
  readForListOrSkip: jest.requireActual('@/src/server/pilot/teachShadow/takeMarks').readForListOrSkip,
  readTakeMarks: jest.fn(),
  readFileFacts: jest.fn(),
}));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockQuery = query as jest.Mock;
const mockReadTakeMarks = readTakeMarks as jest.Mock;
const mockReadFileFacts = readFileFacts as jest.Mock;

beforeEach(() => {
  mockReadTakeMarks.mockReset();
  mockReadFileFacts.mockReset();
  mockReadTakeMarks.mockResolvedValue('not_applied');
  mockReadFileFacts.mockResolvedValue('not_applied');
});

afterEach(() => { jest.clearAllMocks(); });

function principal(overrides: Partial<PilotPrincipal> = {}): PilotPrincipal {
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

const request = (url = 'http://localhost/api/pilot/teach-shadow/released') => new NextRequest(url);

const releasedRow = (overrides: Record<string, unknown> = {}) => ({
  video_session_id: 'vs-1',
  file_name: 'capture.webm',
  capture_take_id: 'take-1',
  training_context: 'sparring',
  take_number: 3,
  camera_view: 'front',
  recorded_at: null,
  created_at: '2026-01-01T00:00:00.000Z',
  status: 'ready',
  scan_state: 'passed',
  clips_cut: 2,
  clips_labelled: 1,
  archive_reason: null,
  ...overrides,
});

test('401 when unauthenticated', async () => {
  mockRequirePrincipal.mockRejectedValueOnce(new Error('Unauthorized'));

  expect((await GET(request())).status).toBe(401);
  expect(mockQuery).not.toHaveBeenCalled();
});

test.each(['athlete', 'parent', 'volunteer', 'staff', 'board', 'platform_owner'])(
  'a %s is refused, and nothing is read on the way to the refusal',
  async (role) => {
    // The same gate the held queue holds. This is the inventory the corpus is
    // built from and the surface that withdraws footage from it; nobody outside
    // the annotator authority has business reading it.
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: role as PilotPrincipal['role'] }));

    expect((await GET(request())).status).toBe(403);
    expect(mockQuery).not.toHaveBeenCalled();
  },
);

test('the home list (no scope): a coach sees only what they uploaded, because it is the archive list', async () => {
  // Scoped to who may ACT: archive enforces the same rule server-side, so a
  // wider list would be a queue of buttons that return 404. The cutter's list
  // is the whole gym (17G-F10, Jason 2026-12-10: "A: All coaches' footage
  // (Recommended)"), asked for with scope=gym; see the cases below.
  mockRequirePrincipal.mockResolvedValueOnce(principal({ accountId: 'coach-7' }));
  mockQuery.mockResolvedValueOnce([]);

  await GET(request());

  const [sql, params] = mockQuery.mock.calls[0]!;
  expect(String(sql)).toContain('uploaded_by_account_id');
  expect(params).toContain('coach-7');
});

test('an organization admin sees the whole gym, because they can archive any of it', async () => {
  mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'organization_admin' }));
  mockQuery.mockResolvedValueOnce([]);

  await GET(request());

  const [sql, params] = mockQuery.mock.calls[0]!;
  expect(String(sql)).not.toContain('uploaded_by_account_id');
  expect(params[0]).toBe('org-1');
});

/*
 * SHADOW-1 17G-F10 (Jason, 2026-12-10: "A: All coaches' footage
 * (Recommended)"): the cutter lists all released teaching footage in the gym,
 * not only the coach's own uploads. OVERWATCH GO on #2561: ready rows only, an
 * unknown scope is a 400, and the home list and archive authority are unchanged.
 */
describe('the cut list, scope=gym (17G-F10)', () => {
  const GYM = 'http://localhost/api/pilot/teach-shadow/released?scope=gym';

  test.each(['coach', 'organization_admin'] as const)(
    'a %s gets the whole gym\'s ready teaching footage, organization from the session',
    async (role) => {
      mockRequirePrincipal.mockResolvedValueOnce(principal({ role, accountId: 'coach-7', organizationId: 'org-1' }));
      mockQuery.mockResolvedValueOnce([releasedRow({ video_session_id: 'vs-other-coach' })]);

      const response = await GET(request(GYM));

      expect(response.status).toBe(200);
      const [sql, params] = mockQuery.mock.calls[0]!;
      const text = String(sql);
      expect(text).not.toContain('uploaded_by_account_id');
      expect(params).not.toContain('coach-7');
      expect(params[0]).toBe('org-1');
      expect(text).toContain('v.organization_id = $1');
      expect(text).toContain('capture_take_id is not null');
      expect(text).toContain("v.status = 'ready'");
      expect(text).not.toContain("'archived'");
      const body = await response.json();
      expect(body.items.map((item: { video_session_id: string }) => item.video_session_id)).toEqual(['vs-other-coach']);
    },
  );

  test('the organization cannot be widened by the caller', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ organizationId: 'org-1' }));
    mockQuery.mockResolvedValueOnce([]);

    await GET(request(`${GYM}&organization_id=org-2&organizationId=org-2`));

    const [, params] = mockQuery.mock.calls[0]!;
    expect(params[0]).toBe('org-1');
    expect(params).not.toContain('org-2');
  });

  test.each(['athlete', 'parent', 'volunteer', 'staff', 'board', 'platform_owner'])(
    'a %s is still refused, and nothing is read',
    async (role) => {
      mockRequirePrincipal.mockResolvedValueOnce(principal({ role: role as PilotPrincipal['role'] }));

      expect((await GET(request(GYM))).status).toBe(403);
      expect(mockQuery).not.toHaveBeenCalled();
    },
  );

  test.each(['all', 'mine', 'GYM', ''])('scope=%s is a 400 and nothing is read', async (scope) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());

    const response = await GET(request(`http://localhost/api/pilot/teach-shadow/released?scope=${scope}`));

    expect(response.status).toBe(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('without scope the home list is unchanged: ready and archived rows, a coach held to their own uploads', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ accountId: 'coach-7' }));
    mockQuery.mockResolvedValueOnce([]);

    await GET(request());

    const [sql, params] = mockQuery.mock.calls[0]!;
    expect(String(sql)).toContain("('ready', 'archived')");
    expect(String(sql)).toContain('uploaded_by_account_id');
    expect(params).toContain('coach-7');
  });
});

test('only teaching footage is listed, and only once it is in circulation', async () => {
  mockRequirePrincipal.mockResolvedValueOnce(principal());
  mockQuery.mockResolvedValueOnce([]);

  await GET(request());

  const [sql] = mockQuery.mock.calls[0]!;
  // The Film Study boundary, the same discriminator the rest of the area uses.
  expect(String(sql)).toContain('capture_take_id is not null');
  // Held footage has its own queue. Archived footage stays listed so the
  // reversible action can actually be reversed.
  expect(String(sql)).toContain("('ready', 'archived')");
});

test('archived rows are marked and carry their reason', async () => {
  mockRequirePrincipal.mockResolvedValueOnce(principal());
  mockQuery.mockResolvedValueOnce([
    releasedRow({ video_session_id: 'vs-live' }),
    releasedRow({ video_session_id: 'vs-gone', status: 'archived', archive_reason: 'test footage' }),
  ]);

  const body = await (await GET(request())).json();

  expect(body.items.map((item: { video_session_id: string; archived: boolean }) => [item.video_session_id, item.archived]))
    .toEqual([['vs-live', false], ['vs-gone', true]]);
  expect(body.items[1].archive_reason).toBe('test footage');
});

test('a restored row reports no reason, though the jsonb key survives the restore', async () => {
  /*
   * setVideoArchiveState merges with `||`, so the archive key stays on the row
   * after a restore. Reporting its reason on live footage would be a false
   * statement about the current state.
   */
  mockRequirePrincipal.mockResolvedValueOnce(principal());
  mockQuery.mockResolvedValueOnce([releasedRow({ status: 'ready', archive_reason: 'a decision since undone' })]);

  const body = await (await GET(request())).json();

  expect(body.items[0]).toMatchObject({ archived: false, archive_reason: null });
});

test('no athlete name crosses this route', async () => {
  /*
   * Teaching media names nobody. athlete_id is NULL on every take-backed row by
   * design and is not read here even so: a surface that selects a column it
   * must never show is one refactor away from showing it.
   */
  mockRequirePrincipal.mockResolvedValueOnce(principal());
  mockQuery.mockResolvedValueOnce([releasedRow()]);

  const response = await GET(request());
  const raw = JSON.stringify(await response.json());

  expect(raw).not.toContain('athlete');
  const [sql] = mockQuery.mock.calls[0]!;
  expect(String(sql)).not.toContain('athlete_id');
});

test('an invalid limit is refused before anything is read', async () => {
  mockRequirePrincipal.mockResolvedValueOnce(principal());

  const response = await GET(request('http://localhost/api/pilot/teach-shadow/released?limit=0'));

  expect(response.status).toBe(400);
  expect(mockQuery).not.toHaveBeenCalled();
});

describe('the take marks for the cut screen (PUNCH-1, PR 2b)', () => {
  const BOXER_A = { boxerGroupId: 'group-a', label: 'Boxer A' };
  const facts = (videoSessionId: string, overrides: Record<string, unknown> = {}) => ({
    videoSessionId, cameraAngle: null, cameraHeight: null, frameWidthPx: null, frameHeightPx: null, syncCueMs: null, ...overrides,
  });

  test('each file carries its take and the take\'s context, which the read selects', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockQuery.mockResolvedValueOnce([releasedRow()]);

    const body = await (await GET(request())).json();

    const [sql] = mockQuery.mock.calls[0]!;
    expect(String(sql)).toContain('v.capture_take_id');
    expect(String(sql)).toContain('rs.training_context');
    expect(body.items[0]).toMatchObject({ capture_take_id: 'take-1', training_context: 'sparring' });
  });

  test('before the migration the items carry no marks and no file facts, and marks_available is false', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockQuery.mockResolvedValueOnce([releasedRow()]);

    const body = await (await GET(request())).json();

    expect(body.marks_available).toBe(false);
    expect(body.items[0]).not.toHaveProperty('marks');
    expect(body.items[0]).not.toHaveProperty('file_facts');
  });

  test('with the migration, each file carries its take\'s marks and its own facts, read for this gym once each', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockQuery.mockResolvedValueOnce([
      releasedRow({ video_session_id: 'vs-1', capture_take_id: 'take-1' }),
      releasedRow({ video_session_id: 'vs-2', capture_take_id: 'take-1' }),
      releasedRow({ video_session_id: 'vs-3', capture_take_id: 'take-2' }),
    ]);
    mockReadTakeMarks.mockResolvedValue(new Map([
      ['take-1', { captureTakeId: 'take-1', fighter1: BOXER_A, fighter2: null, adultsOnlyConfirmedAt: '2026-12-04T10:00:00.000Z' }],
    ]));
    mockReadFileFacts.mockResolvedValue(new Map([['vs-1', facts('vs-1', { cameraAngle: 'side', syncCueMs: 1500 })]]));

    const body = await (await GET(request())).json();

    expect(mockReadTakeMarks).toHaveBeenCalledWith('org-1', ['take-1', 'take-2']);
    expect(mockReadFileFacts).toHaveBeenCalledWith('org-1', ['vs-1', 'vs-2', 'vs-3']);
    expect(body.marks_available).toBe(true);
    expect(body.items[0].marks).toStrictEqual({ fighter1: BOXER_A, fighter2: null, adultsOnlyConfirmedAt: '2026-12-04T10:00:00.000Z' });
    expect(body.items[1].marks).toStrictEqual(body.items[0].marks);
    // A take the read did not return (another gym's, or gone) carries no marks.
    expect(body.items[2].marks).toBeNull();
    expect(body.items[0].file_facts).toStrictEqual({
      cameraAngle: 'side', cameraHeight: null, frameWidthPx: null, frameHeightPx: null, syncCueMs: 1500,
    });
    // An unread fact is null, never 0.
    expect(body.items[1].file_facts).toStrictEqual({
      cameraAngle: null, cameraHeight: null, frameWidthPx: null, frameHeightPx: null, syncCueMs: null,
    });
  });

  test.each([
    ['the take marks read', 'take'],
    ['the file facts read', 'file'],
  ])('a failure of %s never fails the list: it goes out as before', async (_label, which) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockQuery.mockResolvedValueOnce([releasedRow()]);
    mockReadTakeMarks.mockResolvedValue(new Map());
    mockReadFileFacts.mockResolvedValue(new Map());
    const failing = which === 'take' ? mockReadTakeMarks : mockReadFileFacts;
    failing.mockRejectedValue(Object.assign(new Error('connection lost'), { code: '08006' }));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    const response = await GET(request());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.marks_available).toBe(false);
    expect(body.items[0]).not.toHaveProperty('marks');
    expect(warn).toHaveBeenCalledWith(`released footage ${which} marks read failed`, { code: '08006' });
    warn.mockRestore();
  });

  test('an empty list reads no marks', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockQuery.mockResolvedValueOnce([]);

    const body = await (await GET(request())).json();

    expect(body).toStrictEqual({ ok: true, items: [], marks_available: false });
    expect(mockReadTakeMarks).not.toHaveBeenCalled();
    expect(mockReadFileFacts).not.toHaveBeenCalled();
  });
});

describe('the file facts as the route answers them (review B, PR 2b)', () => {
  test('every file fact passes through, and camera_view stays as stored, never the angle (2a-Q1 A)', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockQuery.mockResolvedValueOnce([releasedRow({ video_session_id: 'vs-1', camera_view: 'by the door' })]);
    mockReadTakeMarks.mockResolvedValueOnce(new Map());
    mockReadFileFacts.mockResolvedValueOnce(new Map([['vs-1', { videoSessionId: 'vs-1', cameraAngle: 'side', cameraHeight: 'chest', frameWidthPx: 1920, frameHeightPx: 1080, syncCueMs: 1500 }]]));
    const body = await (await GET(request())).json();
    expect(body.items[0].file_facts).toStrictEqual({ cameraAngle: 'side', cameraHeight: 'chest', frameWidthPx: 1920, frameHeightPx: 1080, syncCueMs: 1500 });
    expect(body.items[0].camera_view).toBe('by the door');
  });

  test('a marks read failing with an error that has no code still leaves the list, logged with code null', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockQuery.mockResolvedValueOnce([releasedRow()]);
    mockReadTakeMarks.mockResolvedValueOnce(new Map());
    mockReadFileFacts.mockRejectedValueOnce(new TypeError('boom'));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(warn).toHaveBeenCalledWith('released footage file marks read failed', { code: null });
    warn.mockRestore();
  });

  test('a code that is not a string is not logged', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockQuery.mockResolvedValueOnce([releasedRow()]);
    mockReadTakeMarks.mockResolvedValueOnce(new Map());
    mockReadFileFacts.mockRejectedValueOnce(Object.assign(new Error('x'), { code: { detail: 'row data' } }));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await GET(request());
    expect(warn).toHaveBeenCalledWith('released footage file marks read failed', { code: null });
    warn.mockRestore();
  });
});
