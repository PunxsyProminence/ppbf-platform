import { NextRequest } from 'next/server';

import { GET, POST } from './route';
import { query, queryOne } from '@/src/server/pilot/db';
import { requirePrincipal } from '@/src/server/pilot/http';
import { assertVideoHasNoLiveClipTags, TaggedClipNotPublishableError } from '@/src/server/pilot/videoClipTags';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { withdrawnConsentAthleteIds } from '@/src/server/pilot/videoPlaybackConsent';

jest.mock('@/src/server/pilot/videoDestination', () => ({
  ...jest.requireActual('@/src/server/pilot/videoDestination'),
  assertVideoIsFilmStudyMedia: jest.fn(),
}));
jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
}));

// CONSENTFIX-1 10E-F2: the list asks which cleared rows' consent stands
// withdrawn. Mocked here (the rule itself is pinned in
// videoPlaybackConsent.test.ts); by default nobody's is.
jest.mock('@/src/server/pilot/videoPlaybackConsent', () => ({
  withdrawnConsentAthleteIds: jest.fn(async () => new Set<string>()),
}));

jest.mock('@/src/server/pilot/videoClipTags', () => ({
  ...jest.requireActual('@/src/server/pilot/videoClipTags'),
  assertVideoHasNoLiveClipTags: jest.fn(),
}));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockNoClipTags = jest.mocked(assertVideoHasNoLiveClipTags);
const mockQuery = query as jest.Mock;
const mockQueryOne = queryOne as jest.Mock;
const mockWithdrawn = jest.mocked(withdrawnConsentAthleteIds);

afterEach(() => {
  jest.clearAllMocks();
});

function principal(overrides: Partial<PilotPrincipal>): PilotPrincipal {
  return {
    accountId: 'acct-1',
    role: 'coach',
    organizationId: 'org-1',
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'ppbf_local',
    ...overrides,
  };
}

function postRequest(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/pilot/publications/create', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function getRequest(query_?: string) {
  return new NextRequest(`http://localhost/api/pilot/publications/create${query_ ? `?${query_}` : ''}`);
}

// Math.min(parseInt(...) || 50, 100) never rejected a negative limit --
// `-5 || 50` stays -5 since a negative number is truthy, and Math.min only
// clamps the UPPER bound -- so it reached Postgres and crashed with an
// unhandled "LIMIT must not be negative", masked as a generic 500.
describe('GET /api/pilot/publications/create (list)', () => {
  test('a negative limit is rejected with 400, never reaches the database', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach' }));

    const res = await GET(getRequest('limit=-5'));

    expect(res.status).toBe(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('a valid limit still lists publications', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach' }));
    // FIXTURE REPAIR, not a weakened assertion: a coach's list is scoped to
    // the gym's live roster, so the route makes ONE roster round trip
    // (organizationActionableRoster) before the publications read. The first
    // queued result answers that lookup; the second is the publications read
    // this test has always been about, and the assertion on it below is
    // unchanged.
    mockQuery
      .mockResolvedValueOnce([{ athlete_id: 'ath-1' }])
      .mockResolvedValueOnce([{ publication_id: 'pub-1' }]);

    const res = await GET(getRequest('limit=10'));

    expect(res.status).toBe(200);
    // consent_withdrawn is false on a row that is not approved and passed.
    expect(await res.json()).toEqual({ items: [{ publication_id: 'pub-1', consent_withdrawn: false }] });
  });
});

// CONSENTFIX-1 10E-F2: an approved, passed publication whose athlete's consent
// now stands withdrawn is marked, so the coach's screen stops calling it ready.
// Asked only for those rows; no other row is marked.
describe('GET /api/pilot/publications/create -- a withdrawal since approval is on the row', () => {
  const row = (over: Record<string, unknown>) => ({
    publication_id: 'pub-x', athlete_id: 'ath-x', status: 'approved', compliance_check_status: 'passed', ...over,
  });

  test('only approved, passed rows are asked about, and only a withdrawn athlete\'s row is marked', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'organization_admin' }));
    mockQuery.mockResolvedValueOnce([
      row({ publication_id: 'pub-a', athlete_id: 'ath-withdrawn' }),
      row({ publication_id: 'pub-b', athlete_id: 'ath-fine' }),
      row({ publication_id: 'pub-c', athlete_id: 'ath-withdrawn', status: 'published' }),
      row({ publication_id: 'pub-d', athlete_id: 'ath-other', status: 'pending_review', compliance_check_status: 'pending' }),
    ]);
    mockWithdrawn.mockResolvedValueOnce(new Set(['ath-withdrawn']));

    const res = await GET(getRequest());
    const { items } = (await res.json()) as { items: Array<{ publication_id: string; consent_withdrawn: boolean }> };

    expect(res.status).toBe(200);
    expect(mockWithdrawn).toHaveBeenCalledWith('org-1', ['ath-withdrawn', 'ath-fine']);
    expect(items.map((item) => [item.publication_id, item.consent_withdrawn])).toEqual([
      ['pub-a', true],
      ['pub-b', false],
      // Published: the takedown already retracts it; not this field's business.
      ['pub-c', false],
      ['pub-d', false],
    ]);
  });

  test('a consent read that fails fails the list, never answering "not withdrawn"', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'organization_admin' }));
    mockQuery.mockResolvedValueOnce([row({})]);
    mockWithdrawn.mockRejectedValueOnce(new Error('connection reset'));
    // jsonError logs an unhandled fault; expected here.
    const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    const res = await GET(getRequest());

    expect(res.status).toBe(500);
    expect(logged).toHaveBeenCalledWith('unhandled-route-error', expect.anything());
    logged.mockRestore();
  });
});

// ---------------------------------------------------------------------------
// WHO READS THE LIST (COACHREACH-1 PR b)
//
// This GET once read `where organization_id = $1` for every allowed role. It
// was then scoped for a coach to athleteIdsForCoach (coach of record plus live
// coverage), because GET /api/pilot/video/list narrowed the same footage to a
// coach's own athletes. Since COACHREACH-1 PR a, video/list shows a coach
// every live athlete of their gym (OD-2026-10-11-007, issue #1480), and the
// publish picker on the same page draws from it. So this list now reaches the
// same athletes: organizationActionableRoster, every live athlete of the
// caller's own organization, still bound as a predicate on the read itself.
//
// Org admins stay unscoped: for that role assertActorCanAccessAthlete IS
// assertAthleteBelongsToOrganization, so the organization filter already is
// the per-athlete gate, and the admin compliance console depends on that reach
// (owner decision, 2026-08-14).
// ---------------------------------------------------------------------------

const OWN_PUBLICATION = {
  publication_id: 'pub-mine',
  video_session_id: 'vid-mine',
  athlete_id: 'ath-mine',
  submitted_by_account_id: 'acct-1',
  title: 'Jab mechanics',
  status: 'draft',
  compliance_check_status: 'pending',
};

// Another coach's publication, for a live athlete of the same gym with whom
// coach acct-1 has no assignment or coverage of any kind.
const OTHER_COACH_PUBLICATION = {
  publication_id: 'pub-other',
  video_session_id: 'vid-other',
  athlete_id: 'ath-other',
  submitted_by_account_id: 'acct-other-coach',
  title: 'Sparring - rib guard',
  status: 'approved',
  compliance_check_status: 'passed',
};

const ALL_PUBLICATIONS = [OWN_PUBLICATION, OTHER_COACH_PUBLICATION];

// The live roster of each organization, as pilot.athletes answers
// `organization_id = $1 and deleted_at is null`.
const LIVE_GYMS: Record<string, string[]> = {
  'org-1': ['ath-mine', 'ath-other'],
  'org-2': ['ath-org2'],
};

const ATHLETE_SCOPE_PREDICATE = /athlete_id = any\(\$(\d+)/;
const SUBMITTER_PREDICATE = /or submitted_by_account_id = \$(\d+)/;

// Stands in for Postgres on pilot.video_publications, honouring the athlete
// predicate and the submitter predicate: when the statement carries
// `athlete_id = any($n)` only the bound ids (or, with the submitter predicate,
// that account's own rows) come back; when it does not, every row comes back.
// A route that filtered rows itself instead of in SQL, or dropped the
// predicate for an empty scope, fails here rather than passing.
function publicationRowsFor(sql: string, params: unknown[], rows: Array<typeof OWN_PUBLICATION>) {
  const match = sql.match(ATHLETE_SCOPE_PREDICATE);
  if (!match) {
    return rows;
  }
  const scoped = params[Number(match[1]) - 1] as string[];
  const submitter = sql.match(SUBMITTER_PREDICATE);
  const author = submitter ? (params[Number(submitter[1]) - 1] as string) : null;
  return rows.filter((row) => scoped.includes(row.athlete_id) || (author !== null && row.submitted_by_account_id === author));
}

// The "my athletes" reads (coach of record, live coverage) name the coach;
// the live-roster read does not.
function isMyAthletesRead(sql: string) {
  return /coach_coverage|coach_id/.test(sql);
}

function isRosterRead(sql: string) {
  return sql.includes('from pilot.athletes') && sql.includes('deleted_at is null') && !isMyAthletesRead(sql);
}

// Neither access.ts nor coachAthleteRoster.ts is mocked here: whatever the
// route asks runs for real against this fake database. It answers the
// live-roster read with the roster of the organization it was bound to, and a
// "my athletes" read with what that coach was assigned or is covering -- in
// these fixtures nothing, as for most coaches of a gym. A route still scoped
// to "my athletes" therefore reads nothing here and fails the whole-gym cases.
function gymDatabase(liveGyms: Record<string, string[]> = LIVE_GYMS, rows: Array<typeof OWN_PUBLICATION> = ALL_PUBLICATIONS) {
  return (sql: string, params: unknown[] = []) => {
    if (sql.includes('pilot.video_publications')) {
      return Promise.resolve(publicationRowsFor(sql, params, rows));
    }
    if (isMyAthletesRead(sql)) {
      return Promise.resolve([]);
    }
    if (isRosterRead(sql)) {
      return Promise.resolve((liveGyms[params[0] as string] ?? []).map((athlete_id) => ({ athlete_id })));
    }
    throw new Error(`unexpected statement in this test: ${sql}`);
  };
}

function publicationsCall() {
  const call = mockQuery.mock.calls.find(([text]) => String(text).includes('pilot.video_publications'));
  if (!call) {
    throw new Error('the route never read pilot.video_publications');
  }
  return { sql: String(call[0]), params: call[1] as unknown[] };
}

function rosterCalls() {
  return mockQuery.mock.calls.filter(([text]) => isRosterRead(String(text)));
}

function idsFrom(payload: unknown) {
  return (payload as { items: Array<{ publication_id: string }> }).items.map((item) => item.publication_id);
}

describe('GET /api/pilot/publications/create -- a coach reads every live athlete of their gym', () => {
  // mockImplementation and any un-consumed mockResolvedValueOnce survive
  // jest.clearAllMocks(), which clears call records only. Reset on both sides
  // so each test here starts from a database that answers exactly what it was
  // given, and so no fake database leaks into the POST suite below.
  beforeEach(() => {
    mockQuery.mockReset();
  });

  afterEach(() => {
    mockQuery.mockReset();
  });

  test("COACHREACH-1: a coach with no assignment reads every live gym athlete's publication, another coach's included", async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach', accountId: 'acct-1' }));
    mockQuery.mockImplementation(gymDatabase());

    const res = await GET(getRequest());

    expect(res.status).toBe(200);
    expect(idsFrom(await res.json())).toEqual(['pub-mine', 'pub-other']);
    // Still a predicate on the read, bound to the gym's live roster.
    const { sql, params } = publicationsCall();
    expect(sql).toMatch(ATHLETE_SCOPE_PREDICATE);
    expect(params).toContainEqual(['ath-mine', 'ath-other']);
    // The "my athletes" lookups are gone: no coverage or coach-of-record read.
    expect(mockQuery.mock.calls.some(([text]) => isMyAthletesRead(String(text)))).toBe(false);
  });

  test("COACHREACH-1: the roster is read for the caller's own organization only", async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach', accountId: 'acct-1', organizationId: 'org-2' }));
    mockQuery.mockImplementation(gymDatabase());

    const res = await GET(getRequest());

    expect(res.status).toBe(200);
    expect(rosterCalls().map(([, params]) => params)).toEqual([['org-2']]);
    const { params } = publicationsCall();
    expect(params[0]).toBe('org-2');
    expect(params).toContainEqual(['ath-org2']);
    expect(params).not.toContainEqual(['ath-mine', 'ath-other']);
  });

  // An empty scope must still BE a scope. An implementation that treated `[]`
  // as "no filter" would hand back every row of the organization.
  test('a gym with no live athlete reads nothing, and the empty scope still reaches the SQL', async () => {
    // A coach who submitted none of these rows: their own submissions would
    // come back whatever the athlete (orSubmittedBy).
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach', accountId: 'acct-submitted-nothing' }));
    mockQuery.mockImplementation(gymDatabase({ 'org-1': [] }));

    const res = await GET(getRequest());

    expect(res.status).toBe(200);
    expect(idsFrom(await res.json())).toEqual([]);
    // The empty scope came from the gym's live roster, not a "my athletes" read.
    expect(rosterCalls().map(([, params]) => params)).toEqual([['org-1']]);
    const { sql, params } = publicationsCall();
    expect(sql).toMatch(ATHLETE_SCOPE_PREDICATE);
    expect(params).toContainEqual([]);
  });

  // Issue #1480 PR B, kept by COACHREACH-1 PR b (Q1 = A): a coach's OWN
  // submissions come back whatever the athlete. With a whole-gym scope this
  // matters only for an athlete id not on the gym's live roster; another
  // coach's row for that athlete does not come back.
  test("a coach's own publication outside the live roster stays on their list; another coach's does not", async () => {
    const ownOutside = { ...OTHER_COACH_PUBLICATION, publication_id: 'pub-own-outside', athlete_id: 'ath-unrostered', submitted_by_account_id: 'acct-1' };
    const otherOutside = { ...OTHER_COACH_PUBLICATION, publication_id: 'pub-other-outside', athlete_id: 'ath-unrostered' };
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach', accountId: 'acct-1' }));
    mockQuery.mockImplementation(gymDatabase(LIVE_GYMS, [OWN_PUBLICATION, ownOutside, otherOutside]));

    const res = await GET(getRequest());

    expect(res.status).toBe(200);
    expect(idsFrom(await res.json())).toEqual(['pub-mine', 'pub-own-outside']);
    const { sql, params } = publicationsCall();
    expect(sql).toMatch(SUBMITTER_PREDICATE);
    expect(params).toContain('acct-1');
  });

  // CONSENTFIX-1 10E-F2, review finding on #2539: the withdrawal mark is asked
  // only for athletes in the caller's scope -- for a coach now every live
  // athlete of the gym, whose playback refusal already says the same. Their
  // own draft outside that scope gets no mark.
  test('COACHREACH-1: the withdrawal mark is asked for every live gym athlete, never for an own draft outside the roster', async () => {
    const clearedMine = { ...OWN_PUBLICATION, status: 'approved', compliance_check_status: 'passed' };
    const clearedOwnOutside = { ...clearedMine, publication_id: 'pub-own-outside', athlete_id: 'ath-unrostered' };
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach', accountId: 'acct-1' }));
    mockQuery.mockImplementation(gymDatabase(LIVE_GYMS, [clearedMine, OTHER_COACH_PUBLICATION, clearedOwnOutside]));
    mockWithdrawn.mockResolvedValueOnce(new Set(['ath-mine', 'ath-other', 'ath-unrostered']));

    const res = await GET(getRequest());
    const { items } = (await res.json()) as { items: Array<{ publication_id: string; consent_withdrawn: boolean }> };

    expect(mockWithdrawn).toHaveBeenCalledWith('org-1', ['ath-mine', 'ath-other']);
    expect(items.map((item) => [item.publication_id, item.consent_withdrawn])).toEqual([
      ['pub-mine', true],
      ['pub-other', true],
      ['pub-own-outside', false],
    ]);
  });

  // Org-scoping IS the gate for this role, so the reach is unchanged and no
  // roster is read. Both spellings of the role, since legacy 'admin' rows are
  // still migrating.
  test.each(['organization_admin', 'admin'] as const)(
    'an %s still reads the whole organization and reads no roster',
    async (role) => {
      mockRequirePrincipal.mockResolvedValueOnce(principal({ role }));
      mockQuery.mockImplementation(gymDatabase({}));

      const res = await GET(getRequest());

      expect(res.status).toBe(200);
      expect(idsFrom(await res.json())).toEqual(['pub-mine', 'pub-other']);
      expect(publicationsCall().sql).not.toMatch(ATHLETE_SCOPE_PREDICATE);
      expect(rosterCalls()).toHaveLength(0);
    },
  );

  // The scope is appended to a statement that builds its own placeholders, so
  // this pins that every $n still resolves to the parameter the caller meant:
  // a shifted binding would silently filter on the wrong value rather than
  // fail loudly.
  test('the athlete scope composes with the status and type filters without shifting a bound parameter', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach', accountId: 'acct-1' }));
    mockQuery.mockImplementation(gymDatabase());

    await GET(getRequest('status=draft&publication_type=research_library&limit=10'));

    const { sql, params } = publicationsCall();
    expect(params).toEqual(['org-1', 'draft', 'research_library', ['ath-mine', 'ath-other'], 'acct-1', 10]);
    const placeholders = [...sql.matchAll(/\$(\d+)/g)].map((match) => Number(match[1]));
    expect(Math.max(...placeholders)).toBe(params.length);
  });
});

// A publication carries a named youth athlete's video into a research or
// public surface, so it must clear the same gates the violations route
// applies: the actor's access to the athlete, and the video session belonging
// to this organization and to that same athlete.
describe('POST /api/pilot/publications/create', () => {
  test('403 when a coach publishes an athlete who is not a live athlete of their own gym', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach' }));
    mockQueryOne.mockResolvedValueOnce(null);

    const res = await POST(
      postRequest({ video_session_id: 'vid-1', athlete_id: 'ath-other', publication_type: 'research_library' }),
    );

    expect(res.status).toBe(403);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('403 when an organization_admin publishes an athlete from another organization', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'organization_admin' }));
    mockQueryOne.mockResolvedValueOnce(null);

    const res = await POST(
      postRequest({ video_session_id: 'vid-1', athlete_id: 'ath-other-org', publication_type: 'research_library' }),
    );

    expect(res.status).toBe(403);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('cross-organization video_session_id returns a hidden not-found response', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach' }));
    mockQueryOne
      .mockResolvedValueOnce({ athlete_id: 'ath-1' }) // assertCoachAssignedToAthlete
      .mockResolvedValueOnce(null); // video session not found in this org

    const res = await POST(
      postRequest({ video_session_id: 'vid-other-org', athlete_id: 'ath-1', publication_type: 'research_library' }),
    );

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Not found' });
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('video_session_id attributed to a different athlete returns a hidden not-found response', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach' }));
    mockQueryOne
      .mockResolvedValueOnce({ athlete_id: 'ath-1' })
      .mockResolvedValueOnce({ video_session_id: 'vid-1', organization_id: 'org-1', athlete_id: 'ath-2' });

    const res = await POST(
      postRequest({ video_session_id: 'vid-1', athlete_id: 'ath-1', publication_type: 'research_library' }),
    );

    expect(res.status).toBe(404);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('201 when the athlete is accessible and the video session matches', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach' }));
    mockQueryOne
      .mockResolvedValueOnce({ athlete_id: 'ath-1' })
      .mockResolvedValueOnce({ video_session_id: 'vid-1', organization_id: 'org-1', athlete_id: 'ath-1', status: 'ready' });
    mockQuery.mockResolvedValueOnce([{ publication_id: 'pub-1' }]);

    const res = await POST(
      postRequest({
        video_session_id: 'vid-1',
        athlete_id: 'ath-1',
        publication_type: 'research_library',
        title: 'Jab mechanics',
      }),
    );

    expect(res.status).toBe(201);
  });

  // A publication drafted from unreleased footage would carry a quarantined --
  // or infected -- file all the way to a passing compliance check, because
  // every later step reads the publication row rather than the video.
  test('a video that has not been released cannot be drafted into a publication', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach' }));
    mockQueryOne
      .mockResolvedValueOnce({ athlete_id: 'ath-1' })
      .mockResolvedValueOnce({ video_session_id: 'vid-1', organization_id: 'org-1', athlete_id: 'ath-1', status: 'quarantined' });

    const res = await POST(
      postRequest({
        video_session_id: 'vid-1',
        athlete_id: 'ath-1',
        publication_type: 'research_library',
        title: 'Jab mechanics',
      }),
    );

    expect(res.status).toBe(409);
    expect((await res.json()).video_status).toBe('quarantined');
    expect(mockQuery).not.toHaveBeenCalled();
  });

  // Audit CL-B4. The attribution check only compared athlete ids when the
  // video HAD one, so unattributed team footage passed for any athlete the
  // caller could reach -- and every later consent check reads only that one
  // child, not whoever is actually in the footage.
  test('an unattributed video cannot be drafted under a single athlete', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach' }));
    mockQueryOne
      .mockResolvedValueOnce({ athlete_id: 'ath-1' })
      .mockResolvedValueOnce({ video_session_id: 'vid-team', organization_id: 'org-1', athlete_id: null, status: 'ready' });

    const res = await POST(
      postRequest({ video_session_id: 'vid-team', athlete_id: 'ath-1', publication_type: 'research_library', title: 'Team drill' }),
    );

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.code).toBe('VIDEO_NOT_ATTRIBUTED');
    expect(body.error).toMatch(/isn't linked to an athlete/);
    expect(mockQuery).not.toHaveBeenCalled();
  });
});

// Tagged sparring and bout clips are staff film study only (owner,
// 2026-10-03). A publication names one athlete and its consent gate checks
// that one; a clip showing two would pass on the first child's consent alone.
test('a tagged clip cannot be drafted into a publication', async () => {
  mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach' }));
  mockQueryOne
    .mockResolvedValueOnce({ athlete_id: 'ath-1' })
    .mockResolvedValueOnce({ video_session_id: 'vid-1', organization_id: 'org-1', athlete_id: 'ath-1', status: 'ready' });
  mockNoClipTags.mockRejectedValueOnce(new TaggedClipNotPublishableError());

  const res = await POST(
    postRequest({ video_session_id: 'vid-1', athlete_id: 'ath-1', publication_type: 'research_library', title: 'Bout' }),
  );

  expect(res.status).toBe(409);
  expect((await res.json()).code).toBe('TAGGED_CLIP_NOT_PUBLISHABLE');
  expect(mockNoClipTags).toHaveBeenCalledWith('org-1', 'vid-1');
  expect(mockQuery).not.toHaveBeenCalled();
});
