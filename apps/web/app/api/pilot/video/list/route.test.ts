import { NextRequest } from 'next/server';

import { GET } from './route';
import { athleteIdsForCoach } from '@/src/server/pilot/access';
import { organizationActionableRoster } from '@/src/server/pilot/coachAthleteRoster';
import { query } from '@/src/server/pilot/db';
import { requirePrincipal } from '@/src/server/pilot/http';
import { BLOCKED_BY_PERSON_SQL, WAITING_FOR_DECISION_SQL } from '@/src/server/pilot/heldVideos';
import { REFUSED_TEAM_CLIP_SQL } from '@/src/server/pilot/refusedTeamClips';
import { staffNamesByAccount } from '@/src/server/pilot/staffNameLookup';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
}));

// The coach's reach list is faked at the access contract (athleteIdsForCoach:
// coach of record UNION active coverage); every other access.ts gate stays
// real. Empty by default so the tests that only read the SQL shape need not
// set it.
jest.mock('@/src/server/pilot/access', () => {
  const actual = jest.requireActual('@/src/server/pilot/access');
  return { ...actual, athleteIdsForCoach: jest.fn(async () => []) };
});

// The coach's whole-gym list (COACHREACH-1, OD-2026-10-11-007) is faked at its
// one read, empty by default, so it never consumes a staged mockQuery result
// meant for the video query.
jest.mock('@/src/server/pilot/coachAthleteRoster', () => ({ organizationActionableRoster: jest.fn(async () => []) }));

// The tagged-clip predicate (videoClipTags.ts). Doubled with a sentinel so
// these tests can see WHERE it lands; the embedded-pg suite proves the real
// predicate, and that it is empty before the migration is applied.
const UNTAGGED_SENTINEL = 'and /*UNTAGGED_ONLY*/ true';
jest.mock('@/src/server/pilot/videoClipTags', () => ({
  untaggedVideoSql: jest.fn(async () => 'and /*UNTAGGED_ONLY*/ true'),
}));

// Who filmed a clip is named on the safeguarding view only; the lookup itself
// is covered in staffNameLookup.test.ts.
jest.mock('@/src/server/pilot/staffNameLookup', () => ({
  staffNamesByAccount: jest.fn(async () => new Map()),
}));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockStaffNames = staffNamesByAccount as jest.Mock;
const mockQuery = query as jest.Mock;
const mockAthleteIdsForCoach = athleteIdsForCoach as jest.Mock;
const mockRoster = organizationActionableRoster as jest.Mock;

afterEach(() => {
  jest.clearAllMocks();
});

function principal(overrides: Partial<PilotPrincipal>): PilotPrincipal {
  return {
    accountId: 'acct-1',
    role: 'athlete',
    organizationId: 'org-1',
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'ppbf_local',
    ...overrides,
  };
}

function request(url = 'http://localhost/api/pilot/video/list') {
  return new NextRequest(url);
}

describe('GET /api/pilot/video/list', () => {
  test('401 when unauthenticated', async () => {
    mockRequirePrincipal.mockRejectedValueOnce(new Error('Unauthorized'));
    const res = await GET(request());
    expect(res.status).toBe(401);
  });

  test('403 for volunteer', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'volunteer' }));
    const res = await GET(request());
    expect(res.status).toBe(403);
  });

  test('403 for staff', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'staff' }));
    const res = await GET(request());
    expect(res.status).toBe(403);
  });

  test('athlete sees only their own videos', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: 'ath-1' }));
    const { queryOne } = jest.requireMock('@/src/server/pilot/db');
    queryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }); // live athlete row
    mockQuery.mockResolvedValueOnce([{ video_session_id: 'v1', athlete_id: 'ath-1' }]);
    const res = await GET(request());
    expect(res.status).toBe(200);
    expect(mockQuery).toHaveBeenCalledWith(expect.stringContaining("status = 'ready'"), ['org-1', 'ath-1', 51, null, null]);
    expect(mockRoster).not.toHaveBeenCalled();
  });

  test("a deleted athlete's surviving session is refused before any video is read", async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: 'ath-1' }));
    const { queryOne } = jest.requireMock('@/src/server/pilot/db');
    queryOne.mockResolvedValueOnce(null); // no live row: deleted_at is set
    const res = await GET(request());
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Forbidden: athlete does not belong to organization' });
    expect(queryOne.mock.calls[0][1]).toEqual(['ath-1', 'org-1']);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('athlete without a linked athlete profile sees no videos', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: null }));
    const res = await GET(request());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [] });
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('400 when parent omits athlete_id', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'parent' }));
    const res = await GET(request());
    expect(res.status).toBe(400);
  });

  test('parent linked to athlete succeeds', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'parent' }));
    const { queryOne } = jest.requireMock('@/src/server/pilot/db');
    queryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    mockQuery.mockResolvedValueOnce([{ video_session_id: 'v1', athlete_id: 'ath-1' }]);
    const res = await GET(request('http://localhost/api/pilot/video/list?athlete_id=ath-1'));
    expect(res.status).toBe(200);
    expect(mockQuery).toHaveBeenCalledWith(expect.stringContaining("status = 'ready'"), ['org-1', 'ath-1', 50]);
    expect(mockRoster).not.toHaveBeenCalled();
  });

  test('403 when parent is not linked to the athlete', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'parent' }));
    const { queryOne } = jest.requireMock('@/src/server/pilot/db');
    queryOne.mockResolvedValueOnce(null);
    const res = await GET(request('http://localhost/api/pilot/video/list?athlete_id=ath-other'));
    expect(res.status).toBe(403);
  });

  test('coach with athlete_id for an assigned athlete succeeds', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach' }));
    const { queryOne } = jest.requireMock('@/src/server/pilot/db');
    queryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    mockQuery.mockResolvedValueOnce([{ video_session_id: 'v1', athlete_id: 'ath-1' }]);
    const res = await GET(request('http://localhost/api/pilot/video/list?athlete_id=ath-1'));
    expect(res.status).toBe(200);
    // A named athlete is the access gate's question, not the list's.
    expect(mockRoster).not.toHaveBeenCalled();
  });

  test("403 when a coach names an athlete who is not a live athlete of their own gym", async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach' }));
    const { queryOne } = jest.requireMock('@/src/server/pilot/db');
    queryOne.mockResolvedValueOnce(null);
    const res = await GET(request('http://localhost/api/pilot/video/list?athlete_id=ath-other'));
    expect(res.status).toBe(403);
  });

  test("COACHREACH-1: coach without athlete_id sees every live athlete of their own gym AND unassigned video", async () => {
    // Unassigned footage (athlete_id is null) is intended and owner-confirmed
    // (2026-08-08); see the route's own comment. The attributed half is the
    // coach's whole live gym (OD-2026-10-11-007): Video Analysis is not a
    // labelled "my athletes" list. A coach assigned nothing still sees it.
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach' }));
    mockAthleteIdsForCoach.mockResolvedValueOnce([]);
    mockRoster.mockResolvedValueOnce([{ athlete_id: 'ath-own' }, { athlete_id: 'ath-unassigned' }]);
    mockQuery.mockResolvedValueOnce([]);
    const res = await GET(request());
    expect(res.status).toBe(200);

    expect(mockRoster).toHaveBeenCalledWith('org-1');
    expect(mockAthleteIdsForCoach).not.toHaveBeenCalled();
    const [sql, params] = mockQuery.mock.calls[0];
    expect(sql).toEqual(expect.stringContaining('athlete_id = any($2::text[])'));
    expect(sql).not.toEqual(expect.stringContaining('coach_id = $2'));
    expect(sql).toEqual(expect.stringContaining('athlete_id is null'));
    // limit + 1 (one row past the page says whether older rows exist) and no
    // cursor on a first page (COACHREACH-1 PR c).
    expect(params).toEqual(['org-1', ['ath-own', 'ath-unassigned'], 51, null, null]);
  });

  test("COACHREACH-1: a coach's list is read for the principal's own organization only", async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach', organizationId: 'org-2' }));
    mockRoster.mockResolvedValueOnce([{ athlete_id: 'ath-7' }]);
    mockQuery.mockResolvedValueOnce([]);
    expect((await GET(request())).status).toBe(200);
    expect(mockRoster).toHaveBeenCalledTimes(1);
    expect(mockRoster).toHaveBeenCalledWith('org-2');
    const [, params] = mockQuery.mock.calls[0];
    expect(params).toEqual(['org-2', ['ath-7'], 51, null, null]);
  });

  test('the coach listing deliberately does NOT pin status, unlike athlete and parent', async () => {
    // Pinning status = 'ready' here would hide a coach's own quarantined
    // upload from them -- it would simply never appear, with no explanation.
    // If someone ever "fixes" this branch to match the other two, this fails
    // and points them at the decision instead of letting it pass review.
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach' }));
    mockQuery.mockResolvedValueOnce([]);
    await GET(request());

    const [sql] = mockQuery.mock.calls[0];
    expect(sql).not.toEqual(expect.stringContaining("status = 'ready'"));
  });

  /*
   * TEACH SHADOW FOOTAGE IS NOT FILM STUDY FOOTAGE, AND THIS IS THE READ SIDE
   * OF THAT.
   *
   * Teach Shadow capture stores an athlete_id -- it must, because the
   * guardian-consent sweep only runs for a video that names one -- so without
   * this filter a teaching example recorded on the gym floor appears in that
   * athlete's film library as though a coach had filmed it for review. The
   * recorders being separate does not separate anything if the reads mix.
   *
   * The organization-admin branch is asserted NOT to filter, in the same
   * breath, because that one feeds safeguarding review and a review that
   * cannot see every file in the organization has a blind spot somebody chose.
   */
  test.each([
    ['athlete', () => principal({ role: 'athlete', athleteId: 'ath-1' }), 'http://localhost/api/pilot/video/list'],
    ['parent', () => principal({ role: 'parent' }), 'http://localhost/api/pilot/video/list?athlete_id=ath-1'],
    ['coach asking about one athlete', () => principal({ role: 'coach' }), 'http://localhost/api/pilot/video/list?athlete_id=ath-1'],
    ['coach listing everything they may see', () => principal({ role: 'coach' }), 'http://localhost/api/pilot/video/list'],
  ])('a %s reading Film Study never sees Teach Shadow footage', async (_label, who, url) => {
    mockRequirePrincipal.mockResolvedValueOnce(who());
    // The parent and named-athlete branches pass through
    // assertActorCanAccessAthlete first, which reads the link with queryOne.
    // Answering it keeps these tests about the listing rather than about the
    // access check, which has its own tests above.
    const { queryOne } = jest.requireMock('@/src/server/pilot/db');
    queryOne.mockResolvedValue({ athlete_id: 'ath-1', coach_id: 'acct-1' });
    mockQuery.mockResolvedValue([]);

    const res = await GET(request(url));

    expect(res.status).toBe(200);
    const listing = mockQuery.mock.calls
      .map(([sql]) => String(sql))
      .find((sql) => sql.includes('from pilot.video_sessions'));
    expect(listing).toContain('capture_take_id is null');
  });

  test('an admin opening Film Study gets the Film Study view, not everything', async () => {
    /*
     * THE DEFECT THIS REPLACED. The filter used to be decided by ROLE, so an
     * organization admin was handed every video -- but an admin is allowed on
     * /coach/video-analysis, which is Film Study and reads this same route.
     * The one person who can see everything therefore saw teaching footage in
     * the film library, which is exactly the blur the separation exists to
     * remove. Film Study is now the default for every role.
     */
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'organization_admin' }));
    mockQuery.mockResolvedValueOnce([]);

    const res = await GET(request());

    expect(res.status).toBe(200);
    expect(String(mockQuery.mock.calls[0]![0])).toContain('capture_take_id is null');
  });

  test('safeguarding review asks for every file, and gets it', async () => {
    // /admin/video-review is the one surface that sends scope=all. A review
    // that could not see every file in the organization would have a blind
    // spot somebody chose.
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'organization_admin' }));
    mockQuery.mockResolvedValueOnce([]);

    const res = await GET(request('http://localhost/api/pilot/video/list?scope=all'));

    expect(res.status).toBe(200);
    expect(String(mockQuery.mock.calls[0]![0])).not.toContain('capture_take_id is null');
  });

  // OD-2026-10-06-025, "Show coach name, hide ID": the review page prints who
  // filmed a clip, and prints a name.
  test('the safeguarding view names who filmed each clip, once per person', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'organization_admin' }));
    mockQuery.mockResolvedValueOnce([
      { video_session_id: 'v1', uploaded_by_account_id: 'coach-a' },
      { video_session_id: 'v2', uploaded_by_account_id: 'coach-a' },
      { video_session_id: 'v3', uploaded_by_account_id: 'coach-b' },
    ]);
    mockStaffNames.mockResolvedValueOnce(new Map([['coach-a', 'Sam Rivera']]));

    const res = await GET(request('http://localhost/api/pilot/video/list?scope=all'));

    expect(mockStaffNames).toHaveBeenCalledWith('org-1', ['coach-a', 'coach-a', 'coach-b']);
    expect((await res.json()).items.map((item: Record<string, string>) => [item.video_session_id, item.uploaded_by_name])).toEqual([
      ['v1', 'Sam Rivera'],
      ['v2', 'Sam Rivera'],
      // The lookup could not name this one: the floor, never the id.
      ['v3', 'Gym office'],
    ]);
  });

  test('the refused-team view names who filmed each clip too', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'organization_admin' }));
    mockQuery.mockResolvedValueOnce([{ video_session_id: 'v1', uploaded_by_account_id: 'coach-a' }]);
    mockStaffNames.mockResolvedValueOnce(new Map([['coach-a', 'Sam Rivera']]));

    const res = await GET(request('http://localhost/api/pilot/video/list?scope=all&filter=refused_team'));

    expect((await res.json()).items[0].uploaded_by_name).toBe('Sam Rivera');
  });

  test('Film Study lists never pay for a name lookup: nobody prints the uploader there', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'organization_admin' }));
    mockQuery.mockResolvedValueOnce([{ video_session_id: 'v1', uploaded_by_account_id: 'coach-a' }]);

    const res = await GET(request());

    expect(mockStaffNames).not.toHaveBeenCalled();
    expect((await res.json()).items[0]).not.toHaveProperty('uploaded_by_name');
  });

  test('a coach cannot ask for every file by naming the scope', async () => {
    // The parameter only ever narrows for everyone else; widening is not a
    // thing a client may request.
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach' }));

    const res = await GET(request('http://localhost/api/pilot/video/list?scope=all'));

    expect(res.status).toBe(403);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('an unrecognised scope is refused rather than quietly ignored', async () => {
    // Silently falling back would mean a surface that misspelled its intent
    // got a different list than it asked for and never found out.
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'organization_admin' }));

    const res = await GET(request('http://localhost/api/pilot/video/list?scope=everything'));

    expect(res.status).toBe(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  describe('filter=refused_team (#1445)', () => {
    test('the review behind the badge reads the same set the badge counts', async () => {
      mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'organization_admin' }));
      mockQuery.mockResolvedValueOnce([{ video_session_id: 'v-refused' }]);

      const res = await GET(request('http://localhost/api/pilot/video/list?scope=all&filter=refused_team&limit=100'));

      expect(res.status).toBe(200);
      expect((await res.json()).items).toEqual([{ video_session_id: 'v-refused', uploaded_by_name: 'Gym office' }]);
      expect(mockQuery).toHaveBeenCalledTimes(1);
      expect(String(mockQuery.mock.calls[0]![0])).toContain(REFUSED_TEAM_CLIP_SQL);
      expect(mockQuery.mock.calls[0]![1]).toEqual(['org-1', 100]);
    });

    test('it may ask for one past a page of 100, so the review can tell "more" from "exactly 100"', async () => {
      mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'organization_admin' }));
      mockQuery.mockResolvedValueOnce([]);

      const res = await GET(request('http://localhost/api/pilot/video/list?scope=all&filter=refused_team&limit=101'));

      expect(res.status).toBe(200);
      expect(mockQuery.mock.calls[0]![1]).toEqual(['org-1', 101]);
    });

    test('a coach cannot reach it: it needs scope=all', async () => {
      mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach' }));

      const res = await GET(request('http://localhost/api/pilot/video/list?scope=all&filter=refused_team'));

      expect(res.status).toBe(403);
      expect(mockQuery).not.toHaveBeenCalled();
    });

    test('without scope=all, or with an unknown filter, it is refused rather than ignored', async () => {
      for (const url of [
        'http://localhost/api/pilot/video/list?filter=refused_team',
        'http://localhost/api/pilot/video/list?scope=all&filter=everything',
      ]) {
        mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'organization_admin' }));
        const res = await GET(request(url));
        expect(res.status).toBe(400);
      }
      expect(mockQuery).not.toHaveBeenCalled();
    });
  });

  describe('filter=held | blocked_by_person (VIDREVIEW-1)', () => {
    test('held reads the waiting set on the server, one past the page, and says if there is more', async () => {
      mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'organization_admin' }));
      const rows = Array.from({ length: 101 }, (_, index) => ({ video_session_id: `v${index}`, uploaded_by_account_id: 'coach-a' }));
      mockQuery.mockResolvedValueOnce(rows);

      const res = await GET(request('http://localhost/api/pilot/video/list?scope=all&filter=held&limit=100'));

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.has_more).toBe(true);
      expect(body.items).toHaveLength(100);
      expect(body.items[0]).not.toHaveProperty('human_review');
      expect(mockQuery).toHaveBeenCalledTimes(1);
      expect(String(mockQuery.mock.calls[0]![0])).toContain(WAITING_FOR_DECISION_SQL);
      expect(mockQuery.mock.calls[0]![1]).toEqual(['org-1', 101]);
    });

    test('blocked_by_person names who decided and never sends their account id', async () => {
      mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'organization_admin' }));
      mockQuery.mockResolvedValueOnce([{
        video_session_id: 'v-blocked',
        uploaded_by_account_id: 'coach-a',
        human_review_by: 'acct-admin-7',
        human_review_at: '2026-08-02T15:30:00.000Z',
        human_review_notes: 'Wrong gym in frame',
      }]);
      mockStaffNames
        .mockResolvedValueOnce(new Map([['coach-a', 'Sam Rivera']]))
        .mockResolvedValueOnce(new Map([['acct-admin-7', 'Riley Admin']]));

      const res = await GET(request('http://localhost/api/pilot/video/list?scope=all&filter=blocked_by_person'));

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(String(mockQuery.mock.calls[0]![0])).toContain(BLOCKED_BY_PERSON_SQL);
      expect(body).toEqual({
        items: [{
          video_session_id: 'v-blocked',
          uploaded_by_account_id: 'coach-a',
          uploaded_by_name: 'Sam Rivera',
          human_review: { decided_by_name: 'Riley Admin', decided_at: '2026-08-02T15:30:00.000Z', notes: 'Wrong gym in frame' },
        }],
        has_more: false,
      });
      expect(JSON.stringify(body)).not.toContain('acct-admin-7');
    });

    test('a decider with no name reads as the floor', async () => {
      mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'organization_admin' }));
      mockQuery.mockResolvedValueOnce([{ video_session_id: 'v', uploaded_by_account_id: 'c', human_review_by: null }]);

      const res = await GET(request('http://localhost/api/pilot/video/list?scope=all&filter=blocked_by_person'));

      expect((await res.json()).items[0].human_review.decided_by_name).toBe('Gym office');
    });

    test.each(['held', 'blocked_by_person'])('%s: a coach cannot reach it, and it needs scope=all', async (filter) => {
      mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach' }));
      const coach = await GET(request(`http://localhost/api/pilot/video/list?scope=all&filter=${filter}`));
      expect(coach.status).toBe(403);

      mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'organization_admin' }));
      const noScope = await GET(request(`http://localhost/api/pilot/video/list?filter=${filter}`));
      expect(noScope.status).toBe(400);

      for (const role of ['athlete', 'parent'] as const) {
        mockRequirePrincipal.mockResolvedValueOnce(principal({ role, athleteId: 'ath-1' }));
        const family = await GET(request(`http://localhost/api/pilot/video/list?scope=all&filter=${filter}&athlete_id=ath-1`));
        expect(family.status).toBe(403);
      }
      expect(mockQuery).not.toHaveBeenCalled();
    });

    test.each(['held', 'blocked_by_person'])('%s refuses an athlete_id rather than ignoring it', async (filter) => {
      mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'organization_admin' }));
      const res = await GET(request(`http://localhost/api/pilot/video/list?scope=all&filter=${filter}&athlete_id=ath-1`));
      expect(res.status).toBe(400);
      expect(mockQuery).not.toHaveBeenCalled();
    });

    test('refused_team is unchanged: same predicate, same answer shape, no has_more', async () => {
      mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'organization_admin' }));
      mockQuery.mockResolvedValueOnce([{ video_session_id: 'v-refused' }]);

      const res = await GET(request('http://localhost/api/pilot/video/list?scope=all&filter=refused_team&limit=101'));

      expect(await res.json()).toEqual({ items: [{ video_session_id: 'v-refused', uploaded_by_name: 'Gym office' }] });
      expect(String(mockQuery.mock.calls[0]![0])).toContain(REFUSED_TEAM_CLIP_SQL);
    });
  });

  test('organization_admin gets org-wide access', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'organization_admin' }));
    mockQuery.mockResolvedValueOnce([{ video_session_id: 'v1' }, { video_session_id: 'v2' }]);
    const res = await GET(request());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.items).toHaveLength(2);
    expect(mockRoster).not.toHaveBeenCalled();
  });

  describe('limit validation', () => {
    test.each(['0', '-1', 'NaN', '3.5', 'abc', '999999999999999999999'])(
      '400 for an invalid limit=%s',
      async (rawLimit) => {
        mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'organization_admin' }));
        const res = await GET(request(`http://localhost/api/pilot/video/list?limit=${rawLimit}`));
        expect(res.status).toBe(400);
      },
    );

    test('excessive limit is clamped to the safe maximum, not rejected', async () => {
      mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'organization_admin' }));
      mockQuery.mockResolvedValueOnce([]);
      const res = await GET(request('http://localhost/api/pilot/video/list?limit=100000'));
      expect(res.status).toBe(200);
      // Clamped to 100; the Video Analysis list reads one row past it to say
      // whether older rows exist (VIDLIST-1).
      expect(mockQuery).toHaveBeenCalledWith(expect.anything(), expect.arrayContaining([101]));
    });

    test('excessive limit is clamped on a one-page admin list too', async () => {
      mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'organization_admin' }));
      mockQuery.mockResolvedValueOnce([]);
      const res = await GET(request('http://localhost/api/pilot/video/list?limit=100000&athlete_id=ath-1'));
      expect(res.status).toBe(200);
      expect(mockQuery.mock.calls[0][1]).toEqual(['org-1', 100, 'ath-1']);
    });
  });
});

/*
 * Tagged sparring and bout clips are STAFF ONLY (owner, 2026-10-03). A clip
 * uploaded under one athlete still carries that athlete_id, so without this
 * filter its title would show up in that athlete's and their parents' list.
 */
describe('GET /api/pilot/video/list tagged clips', () => {
  test('the athlete list leaves tagged clips out', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: 'ath-1' }));
    const { queryOne } = jest.requireMock('@/src/server/pilot/db');
    queryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }); // live athlete row
    mockQuery.mockResolvedValueOnce([]);
    await GET(request());
    expect(mockQuery).toHaveBeenCalledWith(expect.stringContaining(UNTAGGED_SENTINEL), ['org-1', 'ath-1', 51, null, null]);
  });

  test('the parent list leaves tagged clips out', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'parent' }));
    const { queryOne } = jest.requireMock('@/src/server/pilot/db');
    queryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    mockQuery.mockResolvedValueOnce([]);
    await GET(request('http://localhost/api/pilot/video/list?athlete_id=ath-1'));
    expect(mockQuery).toHaveBeenCalledWith(expect.stringContaining(UNTAGGED_SENTINEL), ['org-1', 'ath-1', 50]);
  });

  test('staff lists are not filtered: coaches review tagged clips', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'organization_admin' }));
    mockQuery.mockResolvedValueOnce([]);
    await GET(request());
    expect(mockQuery.mock.calls[0][0]).not.toContain(UNTAGGED_SENTINEL);
  });
});

/*
 * WHAT A FAMILY RECEIVES FROM THE LIST (videoFamilyView.ts, OD-2026-10-06-025).
 * Metadata only: the coach's notes travel with the single-video read after
 * the playback consent check, and the coach's account id never travels to a
 * family at all. Staff still get the storage row.
 */
describe('GET /api/pilot/video/list family projection', () => {
  const storedRow = {
    video_session_id: 'v1',
    title: 'Sparring round 3',
    notes: 'Guard dropped in round 2.',
    file_name: 'r3.mp4',
    file_size_bytes: 100,
    mime_type: 'video/mp4',
    status: 'ready',
    scan_state: 'clean',
    athlete_id: 'ath-1',
    uploaded_by_account_id: 'coach-acct-1',
    created_at: '2026-01-01T00:00:00.000Z',
  };

  test('the athlete list carries no notes and no coach account id', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: 'ath-1' }));
    const { queryOne } = jest.requireMock('@/src/server/pilot/db');
    queryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    mockQuery.mockResolvedValueOnce([storedRow]);
    const res = await GET(request());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.items).toHaveLength(1);
    expect(body.items[0].title).toBe('Sparring round 3');
    expect(body.items[0]).not.toHaveProperty('notes');
    expect(body.items[0]).not.toHaveProperty('uploaded_by_account_id');
    expect(JSON.stringify(body)).not.toContain('coach-acct-1');
    expect(JSON.stringify(body)).not.toContain('Guard dropped');
  });

  test("the parent list of their child's film carries no notes and no coach account id", async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'parent' }));
    const { queryOne } = jest.requireMock('@/src/server/pilot/db');
    queryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    mockQuery.mockResolvedValueOnce([storedRow]);
    const res = await GET(request('http://localhost/api/pilot/video/list?athlete_id=ath-1'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.items[0]).not.toHaveProperty('notes');
    expect(body.items[0]).not.toHaveProperty('uploaded_by_account_id');
    expect(JSON.stringify(body)).not.toContain('coach-acct-1');
  });

  test('a coach still receives the storage row, notes and uploader included', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach' }));
    const { queryOne } = jest.requireMock('@/src/server/pilot/db');
    queryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    mockQuery.mockResolvedValueOnce([storedRow]);
    const res = await GET(request('http://localhost/api/pilot/video/list?athlete_id=ath-1'));
    const body = await res.json();
    expect(body.items[0].notes).toBe('Guard dropped in round 2.');
    expect(body.items[0].uploaded_by_account_id).toBe('coach-acct-1');
  });
});

/*
 * "SHOW OLDER" ON THE COACH LIST (COACHREACH-1 PR c; REVIEW-3P 30C-F2, with
 * 10D-F3, 10E-F3, 16G-F2, 18J-F2). Since PR a the coach list with no athlete is
 * the newest page of the whole gym's clips; it now says whether older rows
 * exist and takes a cursor (before_at + before_id, the CAPS-1 shape) for them.
 */
describe('GET /api/pilot/video/list -- the coach list pages back', () => {
  type Clip = { video_session_id: string; athlete_id: string | null; created_at: string; title: string };

  // Stands in for Postgres on pilot.video_sessions for the coach list: it
  // honours the reach predicate, the cursor (at millisecond precision, as the
  // SQL compares), the order with its tie-breaker, and the bound limit.
  function videoDatabase(clips: Clip[]) {
    return (sql: string, params: unknown[]) => {
      if (!sql.includes('pilot.video_sessions')) throw new Error(`unexpected statement: ${sql}`);
      const [, reach, limit, beforeAt, beforeId] = params as [string, string[], number, string | null, string | null];
      const key = (clip: Clip) => [new Date(clip.created_at).toISOString(), clip.video_session_id] as const;
      return Promise.resolve(
        clips
          .filter((clip) => clip.athlete_id === null || reach.includes(clip.athlete_id))
          .filter((clip) => {
            if (beforeAt === null) return true;
            const [at, id] = key(clip);
            return at < beforeAt || (at === beforeAt && id < (beforeId as string));
          })
          .sort((a, b) => {
            const [aAt, aId] = key(a);
            const [bAt, bId] = key(b);
            return aAt === bAt ? (aId < bId ? 1 : -1) : aAt < bAt ? 1 : -1;
          })
          .slice(0, limit),
      );
    };
  }

  const clip = (n: number, athlete: string | null, at: string): Clip => ({
    video_session_id: `v${String(n).padStart(3, '0')}`, athlete_id: athlete, created_at: at, title: `Clip ${n}`,
  });

  // 52 clips of live athletes, one minute apart, plus two sharing a timestamp.
  const gymClips = (): Clip[] => [
    ...Array.from({ length: 52 }, (_, i) => clip(i, i % 3 === 0 ? null : 'ath-live', new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString())),
    clip(900, 'ath-live', '2026-10-01T00:00:00.000Z'),
    clip(901, 'ath-live', '2026-10-01T00:00:00.000Z'),
  ];

  async function coachPage(url = 'http://localhost/api/pilot/video/list') {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach' }));
    const res = await GET(request(url));
    return { status: res.status, body: (await res.json()) as { items?: Clip[]; has_more?: boolean; error?: string } };
  }

  function cursorUrl(last: Clip) {
    return `http://localhost/api/pilot/video/list?before_at=${encodeURIComponent(last.created_at)}&before_id=${last.video_session_id}`;
  }

  beforeEach(() => {
    mockQuery.mockReset();
    mockRoster.mockResolvedValue([{ athlete_id: 'ath-live' }]);
  });

  afterEach(() => {
    mockQuery.mockReset();
    mockRoster.mockReset();
    mockRoster.mockImplementation(async () => []);
  });

  test('COACHREACH-1: the first page says older clips exist, and the last page says none do', async () => {
    mockQuery.mockImplementation(videoDatabase(gymClips()));

    const first = await coachPage();
    expect(first.status).toBe(200);
    expect(first.body.items).toHaveLength(50);
    expect(first.body.has_more).toBe(true);

    const last = await coachPage(cursorUrl(first.body.items![49]));
    expect(last.body.items).toHaveLength(4);
    expect(last.body.has_more).toBe(false);
  });

  test('COACHREACH-1: paging back reaches every clip once, in order, across a shared timestamp', async () => {
    const clips = gymClips();
    mockQuery.mockImplementation(videoDatabase(clips));

    const seen: string[] = [];
    let url = 'http://localhost/api/pilot/video/list?limit=7';
    for (let i = 0; i < 20; i += 1) {
      const { body } = await coachPage(url);
      seen.push(...body.items!.map((item) => item.video_session_id));
      if (!body.has_more) break;
      url = `${cursorUrl(body.items![body.items!.length - 1])}&limit=7`;
    }
    expect(seen).toHaveLength(clips.length);
    expect(new Set(seen).size).toBe(clips.length);
    // The two clips sharing a timestamp come last, tie broken by id.
    expect(seen.slice(-2)).toEqual(['v901', 'v900']);
  });

  // Overwatch's GO on #2679: what the first page hides, an older page hides.
  // An older page is the same statement with the cursor bound, so the two
  // texts are identical; a deleted athlete (not on the live roster) never
  // reaches either.
  test('COACHREACH-1: an older page is the same statement as the first, so it hides exactly what the first hides', async () => {
    const deletedAthleteClip = clip(950, 'ath-deleted', '2026-09-01T00:00:00.000Z');
    mockQuery.mockImplementation(videoDatabase([...gymClips(), deletedAthleteClip]));

    const first = await coachPage();
    const older = await coachPage(cursorUrl(first.body.items![49]));

    const [firstSql, firstParams] = mockQuery.mock.calls[0];
    const [olderSql, olderParams] = mockQuery.mock.calls[1];
    expect(olderSql).toBe(firstSql);
    expect(olderParams.slice(0, 3)).toEqual(firstParams.slice(0, 3));
    expect(firstParams.slice(3)).toEqual([null, null]);
    expect(olderParams.slice(3)).toEqual([first.body.items![49].created_at, first.body.items![49].video_session_id]);
    // Every first-page predicate is in that one statement.
    expect(firstSql).toContain('organization_id = $1');
    expect(firstSql).toContain('capture_take_id is null');
    expect(firstSql).toContain('athlete_id is null or athlete_id = any($2::text[])');
    expect(firstSql).toContain("order by date_trunc('milliseconds', created_at) desc, video_session_id desc");
    // The deleted athlete's clip is on no page; the roster is the live one.
    const allIds = [...first.body.items!, ...older.body.items!].map((item) => item.video_session_id);
    expect(allIds).not.toContain('v950');
    expect(mockRoster).toHaveBeenCalledWith('org-1');
    // Tagged clips are treated on an older page exactly as on the first: the
    // staff list carries no tagged-clip predicate on either (route.ts, tagged
    // clips are hidden from athletes and parents only).
    expect(firstSql).not.toContain(UNTAGGED_SENTINEL);
  });

  test.each([
    ['half a cursor', 'before_at=2026-11-01T00:00:00.000Z'],
    ['the other half', 'before_id=v1'],
    ['a date that is not one', 'before_at=yesterday&before_id=v1'],
    ['an empty id', 'before_at=2026-11-01T00:00:00.000Z&before_id=%20'],
  ])('COACHREACH-1: %s is a 400 that never reaches the database', async (_label, query) => {
    const res = await coachPage(`http://localhost/api/pilot/video/list?${query}`);
    expect(res.status).toBe(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test.each([
    ['an athlete naming an athlete', principal({ role: 'athlete', athleteId: 'ath-1' }), '&athlete_id=ath-2'],
    ['a parent', principal({ role: 'parent' }), '&athlete_id=ath-1'],
    ['a coach naming an athlete', principal({ role: 'coach' }), '&athlete_id=ath-1'],
    ['an organization admin naming an athlete', principal({ role: 'organization_admin' }), '&athlete_id=ath-1'],
    ['an organization admin on the safeguarding view', principal({ role: 'organization_admin' }), '&scope=all'],
    ['an organization admin listing refused team clips', principal({ role: 'organization_admin' }), '&scope=all&filter=refused_team'],
  ])('COACHREACH-1: a cursor from %s is refused, never answered with a first page again', async (_label, who, extra) => {
    mockRequirePrincipal.mockResolvedValueOnce(who);
    const res = await GET(request(`http://localhost/api/pilot/video/list?before_at=2026-11-01T00:00:00.000Z&before_id=v1${extra}`));
    expect(res.status).toBe(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('every other list answers exactly as before: no has_more, the limit as asked', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'organization_admin' }));
    mockQuery.mockResolvedValueOnce([{ video_session_id: 'v1' }]);
    const named = await GET(request('http://localhost/api/pilot/video/list?athlete_id=ath-1'));
    expect(await named.json()).toEqual({ items: [{ video_session_id: 'v1' }] });
    expect(mockQuery.mock.calls[0][1]).toEqual(['org-1', 50, 'ath-1']);

    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'organization_admin' }));
    mockQuery.mockResolvedValueOnce([{ video_session_id: 'v2', uploaded_by_account_id: 'acct-9' }]);
    const everything = await GET(request('http://localhost/api/pilot/video/list?scope=all'));
    const body = await everything.json();
    expect(body).not.toHaveProperty('has_more');
    expect(body.items.map((item: { video_session_id: string }) => item.video_session_id)).toEqual(['v2']);
    expect(mockQuery.mock.calls[1][1]).toEqual(['org-1', 50]);
  });
});

/*
 * "SHOW OLDER" FOR THE ORGANIZATION ADMIN (VIDLIST-1; REVIEW-3P 31C-F2).
 * Video Analysis admits an admin and reads this list with no athlete; it was
 * cut at 50 with nothing saying so, and the "Show older" a re-read offered was
 * a 400. Overwatch's ruling: the admin pages the same list it already read,
 * with the same cursor, and no one gets a clip they could not read before.
 */
describe('GET /api/pilot/video/list -- the admin Video Analysis list pages back', () => {
  type Clip = { video_session_id: string; athlete_id: string | null; created_at: string; title: string };

  // Stands in for Postgres on pilot.video_sessions for the admin list: it
  // honours the deleted-athlete predicate (only when the statement carries
  // it), the cursor at millisecond precision, the order with its
  // tie-breaker, and the bound limit. Params: org, limit, before_at, before_id.
  function adminVideoDatabase(clips: Clip[]) {
    return (sql: string, params: unknown[]) => {
      if (!sql.includes('pilot.video_sessions')) throw new Error(`unexpected statement: ${sql}`);
      const [, limit, beforeAt, beforeId] = params as [string, number, string | null, string | null];
      const key = (clip: Clip) => [new Date(clip.created_at).toISOString(), clip.video_session_id] as const;
      return Promise.resolve(
        clips
          .filter((clip) => !sql.includes('deleted_athlete') || clip.athlete_id !== 'ath-deleted')
          .filter((clip) => {
            if (beforeAt === null) return true;
            const [at, id] = key(clip);
            return at < beforeAt || (at === beforeAt && id < (beforeId as string));
          })
          .sort((a, b) => {
            const [aAt, aId] = key(a);
            const [bAt, bId] = key(b);
            return aAt === bAt ? (aId < bId ? 1 : -1) : aAt < bAt ? 1 : -1;
          })
          .slice(0, limit),
      );
    };
  }

  const clip = (n: number, athlete: string | null, at: string): Clip => ({
    video_session_id: `v${String(n).padStart(3, '0')}`, athlete_id: athlete, created_at: at, title: `Clip ${n}`,
  });

  // 52 clips, one minute apart, some unassigned, plus two sharing a timestamp
  // and one of a deleted athlete's.
  const orgClips = (): Clip[] => [
    ...Array.from({ length: 52 }, (_, i) => clip(i, i % 3 === 0 ? null : 'ath-live', new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString())),
    clip(900, 'ath-live', '2026-10-01T00:00:00.000Z'),
    clip(901, 'ath-live', '2026-10-01T00:00:00.000Z'),
    clip(950, 'ath-deleted', '2026-09-01T00:00:00.000Z'),
  ];

  async function adminPage(role: 'organization_admin' | 'admin', url = 'http://localhost/api/pilot/video/list') {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role }));
    const res = await GET(request(url));
    return { status: res.status, body: (await res.json()) as { items?: Clip[]; has_more?: boolean; error?: string } };
  }

  function cursorUrl(last: Clip) {
    return `http://localhost/api/pilot/video/list?before_at=${encodeURIComponent(last.created_at)}&before_id=${last.video_session_id}`;
  }

  beforeEach(() => {
    mockQuery.mockReset();
  });

  afterEach(() => {
    mockQuery.mockReset();
  });

  test.each(['organization_admin', 'admin'] as const)(
    'VIDLIST-1: %s -- the first page says older clips exist, and "Show older" answers the rest',
    async (role) => {
      mockQuery.mockImplementation(adminVideoDatabase(orgClips()));

      const first = await adminPage(role);
      expect(first.status).toBe(200);
      expect(first.body.items).toHaveLength(50);
      expect(first.body.has_more).toBe(true);

      const last = await adminPage(role, cursorUrl(first.body.items![49]));
      expect(last.status).toBe(200);
      expect(last.body.items).toHaveLength(4);
      expect(last.body.has_more).toBe(false);
    },
  );

  test('VIDLIST-1: paging back reaches every clip the admin could read once, in order, and no other', async () => {
    const clips = orgClips();
    mockQuery.mockImplementation(adminVideoDatabase(clips));

    const seen: string[] = [];
    let url = 'http://localhost/api/pilot/video/list?limit=7';
    for (let i = 0; i < 20; i += 1) {
      const { body } = await adminPage('organization_admin', url);
      seen.push(...body.items!.map((item) => item.video_session_id));
      if (!body.has_more) break;
      url = `${cursorUrl(body.items![body.items!.length - 1])}&limit=7`;
    }
    const readable = clips.filter((c) => c.athlete_id !== 'ath-deleted');
    expect(seen).toHaveLength(readable.length);
    expect(new Set(seen)).toEqual(new Set(readable.map((c) => c.video_session_id)));
    expect(seen).not.toContain('v950');
    // The two clips sharing a timestamp come last, tie broken by id.
    expect(seen.slice(-2)).toEqual(['v901', 'v900']);
  });

  test('VIDLIST-1: an older page is the same statement as the first, with every predicate the admin list had', async () => {
    mockQuery.mockImplementation(adminVideoDatabase(orgClips()));

    const first = await adminPage('organization_admin');
    const older = await adminPage('organization_admin', cursorUrl(first.body.items![49]));

    const [firstSql, firstParams] = mockQuery.mock.calls[0];
    const [olderSql, olderParams] = mockQuery.mock.calls[1];
    expect(olderSql).toBe(firstSql);
    expect(firstParams).toEqual(['org-1', 51, null, null]);
    expect(olderParams).toEqual(['org-1', 51, first.body.items![49].created_at, first.body.items![49].video_session_id]);

    // The admin's one-page statement (still used when an athlete is named):
    // every predicate in it is in the paged statement, word for word.
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'organization_admin' }));
    mockQuery.mockImplementationOnce(async () => []);
    await GET(request('http://localhost/api/pilot/video/list?athlete_id=ath-1'));
    const onePageSql = String(mockQuery.mock.calls[2][0]);
    const notDeleted = onePageSql.slice(onePageSql.indexOf('and not exists'), onePageSql.indexOf('order by')).trim();
    expect(notDeleted).toContain('deleted_athlete');
    expect(firstSql).toContain(notDeleted);
    expect(firstSql).toContain('where organization_id = $1 and capture_take_id is null');
    // The fake database reads params by position, so the placeholders are
    // pinned here: limit $2, the cursor $3 (a timestamp) and $4 (an id).
    expect(firstSql).toContain("(date_trunc('milliseconds', created_at), video_session_id) < ($3::timestamptz, $4::text)");
    expect(firstSql).toContain('$3::timestamptz is null');
    expect(firstSql).toContain("order by date_trunc('milliseconds', created_at) desc, video_session_id desc");
    expect(firstSql).toMatch(/limit \$2\s*$/);
    // No roster, no tagged-clip predicate: the staff list's shape is kept.
    expect(mockRoster).not.toHaveBeenCalled();
    expect(firstSql).not.toContain(UNTAGGED_SENTINEL);
    const allIds = [...first.body.items!, ...older.body.items!].map((item) => item.video_session_id);
    expect(allIds).not.toContain('v950');
  });

  test('VIDLIST-1: rows carry the same fields as before; no playback URL or token is added', async () => {
    mockQuery.mockImplementation(adminVideoDatabase(orgClips()));
    const first = await adminPage('organization_admin');
    const body = JSON.stringify(first.body);
    expect(body).not.toMatch(/sas|playback|url|token/i);
    expect(Object.keys(first.body).sort()).toEqual(['has_more', 'items']);
  });

  // VIDREVIEW-1 PR b1: My Film pages.
  describe("the athlete's own list pages (VIDREVIEW-1 PR b1)", () => {
    const row = (n: number) => ({
      video_session_id: `v${String(n).padStart(3, '0')}`,
      athlete_id: 'ath-1',
      title: `t${n}`,
      file_name: 'f.mp4',
      file_size_bytes: 1,
      status: 'ready',
      created_at: new Date(Date.UTC(2026, 6, 30) - n * 1000),
    });
    async function athleteGet(url: string, rows: unknown[]) {
      mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: 'ath-1' }));
      const { queryOne } = jest.requireMock('@/src/server/pilot/db');
      queryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
      mockQuery.mockResolvedValueOnce(rows);
      return GET(request(url));
    }

    test('reads one row past the page, with the same millisecond truncation in the order and in the comparison', async () => {
      await athleteGet('http://localhost/api/pilot/video/list', []);
      const [sql, params] = mockQuery.mock.calls[0];
      expect(sql).toContain("(date_trunc('milliseconds', created_at), video_session_id) < ($4::timestamptz, $5::text)");
      expect(sql).toContain("order by date_trunc('milliseconds', created_at) desc, video_session_id desc");
      expect(params).toEqual(['org-1', 'ath-1', 51, null, null]);
    });

    test('has_more is false and the cursor null when the page is not full (49, 50 rows)', async () => {
      for (const count of [49, 50]) {
        const res = await athleteGet('http://localhost/api/pilot/video/list', Array.from({ length: count }, (_, i) => row(i)));
        const body = await res.json();
        expect(body.items).toHaveLength(count);
        expect(body.has_more).toBe(false);
        expect(body.next_cursor).toBeNull();
      }
    });

    test('51 rows: 50 are returned, has_more is true, and the cursor is the LAST RETURNED row, not the extra one', async () => {
      const res = await athleteGet('http://localhost/api/pilot/video/list', Array.from({ length: 51 }, (_, i) => row(i)));
      const body = await res.json();
      expect(body.items).toHaveLength(50);
      expect(body.has_more).toBe(true);
      expect(body.next_cursor).toEqual({ before_at: row(49).created_at.toISOString(), before_id: 'v049' });
    });

    test('a cursor is passed through to the statement, and the athlete keeps no coach fields', async () => {
      const res = await athleteGet('http://localhost/api/pilot/video/list?before_at=2026-07-29T23:59:00.000Z&before_id=v010', [row(11)]);
      expect(res.status).toBe(200);
      expect(mockQuery.mock.calls[0][1]).toEqual(['org-1', 'ath-1', 51, '2026-07-29T23:59:00.000Z', 'v010']);
      const body = await res.json();
      expect(JSON.stringify(body.items)).not.toMatch(/notes|uploaded_by/);
    });

    test('a parent answer carries no paging fields', async () => {
      mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'parent' }));
      const { queryOne } = jest.requireMock('@/src/server/pilot/db');
      queryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
      mockQuery.mockResolvedValueOnce([row(1)]);
      const res = await GET(request('http://localhost/api/pilot/video/list?athlete_id=ath-1'));
      expect(Object.keys(await res.json())).toEqual(['items']);
    });
  });
});
