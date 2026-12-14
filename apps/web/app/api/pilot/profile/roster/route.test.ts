import { NextRequest } from 'next/server';

import { GET } from './route';
import { query } from '@/src/server/pilot/db';
import { getAccountProfiles } from '@/src/server/pilot/profileDb';
import { requirePrincipal } from '@/src/server/pilot/http';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

// requirePrincipal is faked; the real jsonError and the real access.ts are
// kept, so the role gate under test is the actual gate. profileVisibility and
// profileIdentity are real too -- the portrait decision that would have served
// a withdrawn child's face is the real one, not a stub that could agree with
// the test by accident.
jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/profileDb', () => ({
  getAccountProfiles: jest.fn(),
}));

jest.mock('@/src/server/pilot/db', () => ({
  query: jest.fn(),
}));

// The reach list is access.ts's real athleteIdsForCoach (coach of record
// UNION active coverage) running against the faked db: both children are
// this coach's own, and the stand-in below answers that query by
// returning every fixture row filed under the coach.

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockGetAccountProfiles = getAccountProfiles as jest.Mock;
const mockQuery = query as jest.Mock;

const COACH = 'coach-alvarez@punxsyprominence.org';

interface AthleteFixture {
  readonly organization_id: string;
  readonly athlete_id: string;
  readonly account_id: string | null;
  readonly full_name: string;
  readonly dob: string | null;
  readonly coach_id: string;
  readonly deleted_at: string | null;
}

// Two children on one coach's roster, identical in every respect that decides
// what may be shown -- both minors, both with a released portrait on file, both
// this coach's own. The ONLY difference is that one has withdrawn and been
// soft-deleted. That is deliberate: it means nothing but deleted_at can be
// responsible for a difference in the response.
const ATHLETES: readonly AthleteFixture[] = [
  {
    organization_id: 'org-1',
    athlete_id: 'ATH-ACTIVE',
    account_id: 'acct-active',
    full_name: 'Marisol Vance',
    dob: '2012-03-04',
    coach_id: COACH,
    deleted_at: null,
  },
  {
    organization_id: 'org-1',
    athlete_id: 'ATH-WITHDRAWN',
    account_id: 'acct-withdrawn',
    full_name: 'Devon Pike',
    dob: '2013-09-17',
    coach_id: COACH,
    deleted_at: '2026-06-01T00:00:00.000Z',
  },
];

/**
 * A stand-in for Postgres that actually honours the predicate.
 *
 * A mock that answers with whatever rows the test hands it would assert its own
 * fixture and pass just as happily against a WHERE clause that filters nothing
 * -- which is exactly the bug this file exists to hold closed. So this reads the
 * SQL the route really built and applies the same narrowing the database would:
 * the organization, the coach when the query scopes to one, and the soft-delete
 * exclusion only if the route asked for it. Drop `and a.deleted_at is null` from
 * route.ts and these tests fail.
 */
function answerAthletesQuery(sql: string, params: readonly unknown[]) {
  // athleteIdsForCoach's own select: assigned athletes for this coach.
  if (/select athlete_id from pilot\.athletes/.test(sql) && !/left join pilot\.accounts/.test(sql)) {
    return ATHLETES.filter((row) => row.organization_id === params[0] && row.coach_id === params[1])
      .filter((row) => row.deleted_at === null)
      .map((row) => ({ athlete_id: row.athlete_id }));
  }
  const excludesSoftDeleted = /and\s+a\.deleted_at\s+is\s+null/i.test(sql);
  const scopedToReach = sql.includes('a.athlete_id = any($2::text[])');

  return ATHLETES.filter((row) => row.organization_id === params[0])
    .filter((row) => (scopedToReach ? (params[1] as string[]).includes(row.athlete_id) : true))
    .filter((row) => (excludesSoftDeleted ? row.deleted_at === null : true))
    // The real select list does not carry deleted_at, so neither does this.
    .map((row) => ({
      athlete_id: row.athlete_id,
      account_id: row.account_id,
      full_name: row.full_name,
      dob: row.dob,
      coach_id: row.coach_id,
    }));
}

function principal(overrides: Partial<PilotPrincipal> = {}): PilotPrincipal {
  return {
    accountId: COACH,
    role: 'coach',
    organizationId: 'org-1',
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'microsoft',
    ...overrides,
  } as PilotPrincipal;
}

function makeRequest(search = ''): NextRequest {
  return new NextRequest(`http://localhost/api/pilot/profile/roster${search}`, { method: 'GET' });
}

function releasedPortraitProfile(accountId: string) {
  return {
    organizationId: 'org-1',
    accountId,
    nickname: 'Sparks',
    nicknameClearedAt: null,
    corner: 'red',
    program: 'boxing',
    photoBlobPath: `/blob/${accountId}.jpg`,
    photoContentType: 'image/jpeg',
    photoReviewState: 'released',
  };
}

async function rosterItems(search = '') {
  const response = await GET(makeRequest(search));
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    ok: boolean;
    items: Array<Record<string, unknown>>;
  };
  return body.items;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRequirePrincipal.mockResolvedValue(principal());
  mockQuery.mockImplementation(async (sql: string, params: readonly unknown[] = []) =>
    (sql.includes('pilot.athletes') ? answerAthletesQuery(sql, params) : []));
  // Both children have a released portrait on file. If the withdrawn one ever
  // reaches the mapping step, her face is served.
  mockGetAccountProfiles.mockImplementation(async (_organizationId: string, accountIds: string[]) =>
    new Map(accountIds.map((id) => [id, releasedPortraitProfile(id)])));
});

// A withdrawn athlete is soft-deleted, not removed: pilot.athletes keeps the row
// for the retention window so the purge can act on it later. Every read path
// therefore has to exclude it, or the withdrawal never reaches a screen. When
// this route did not, a child whose family had asked to be removed stayed on the
// live coach roster -- full name, date of birth and portrait -- for two years.
describe('a withdrawn athlete leaves the coach roster', () => {
  test('the coach-scoped roster drops the soft-deleted child and keeps the active one', async () => {
    const items = await rosterItems();

    expect(items.map((item) => item.athlete_id)).toEqual(['ATH-ACTIVE']);
  });

  test('the organization-wide roster drops the soft-deleted child too', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: 'organization_admin', accountId: 'admin-1' }));

    const items = await rosterItems('?scope=organization');

    expect(items.map((item) => item.athlete_id)).toEqual(['ATH-ACTIVE']);
  });

  // Not just absent from the id list: none of the three things the finding named
  // -- name, date of birth, portrait -- may survive anywhere in the payload.
  test('no name, date of birth or portrait of the withdrawn child is in the response', async () => {
    for (const search of ['', '?scope=organization']) {
      mockRequirePrincipal.mockResolvedValue(
        search === '' ? principal() : principal({ role: 'organization_admin', accountId: 'admin-1' }),
      );

      const items = await rosterItems(search);
      const payload = JSON.stringify(items);

      expect(payload).not.toContain('ATH-WITHDRAWN');
      expect(payload).not.toContain('Devon Pike');
      expect(payload).not.toContain('2013-09-17');
      expect(payload).not.toContain('acct-withdrawn');
      expect(items.some((item) => item.photo_available === true && item.account_id === 'acct-withdrawn'))
        .toBe(false);
    }
  });

  // The active child must still arrive whole. A filter that quietly emptied the
  // roster would satisfy every assertion above and break the gym floor.
  test('the active child still arrives with the portrait a coach is entitled to', async () => {
    const items = await rosterItems();

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      athlete_id: 'ATH-ACTIVE',
      account_id: 'acct-active',
      full_name: 'Marisol Vance',
      is_mine: true,
      // The real decidePortrait ran: a minor's own coach of record is inside the
      // circle, so the photo is served. This is what the withdrawn child was
      // still getting.
      photo_available: true,
    });
    expect(items[0].ring_name).toBe('Sparks');
  });

  test('an athlete deleted_at of null is what keeps a row, not merely being present in the table', async () => {
    const items = await rosterItems();

    expect(items).toHaveLength(1);
    // Sanity-check the harness itself: with the predicate dropped from the SQL,
    // the same fixture yields both children. That is the pre-fix behaviour, and
    // it is why the assertions above are not tautological.
    const unfiltered = answerAthletesQuery(
      `select a.athlete_id from pilot.athletes a where a.organization_id = $1 and a.coach_id = $2`,
      ['org-1', COACH],
    );
    expect(unfiltered.map((row) => row.athlete_id)).toEqual(['ATH-ACTIVE', 'ATH-WITHDRAWN']);
  });
});

describe('the soft-delete exclusion is in the SQL on every branch', () => {
  test('the coach-scoped query asks the database to exclude soft-deleted athletes', async () => {
    await rosterItems();

    const [sql, params] = mockQuery.mock.calls[1] as [string, unknown[]];
    expect(sql).toContain('from pilot.athletes');
    // The coach-scope clause, asserted on the SQL text itself rather than only
    // on `params` -- the fixture puts both athletes on the same coach, so a
    // params-only check would still pass if this clause were ever accidentally
    // dropped from the query (Copilot review, PR #471).
    expect(sql).toContain('a.athlete_id = any($2::text[])');
    expect(sql).toContain('and a.deleted_at is null');
    expect(params).toEqual(['org-1', ['ATH-ACTIVE']]);
  });

  test('the organization-wide query asks for it as well', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: 'organization_admin', accountId: 'admin-1' }));

    await rosterItems('?scope=organization');

    const [sql, params] = mockQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('from pilot.athletes');
    expect(sql).toContain('and a.deleted_at is null');
    expect(params).toEqual(['org-1']);
  });

  // Every read of pilot.athletes this route makes, not just the one that was
  // reported. If a third branch is ever added without the predicate, this fails.
  test('no query this route makes reads pilot.athletes without the predicate', async () => {
    for (const [search, actor] of [
      ['', principal()],
      ['?scope=organization', principal({ role: 'organization_admin', accountId: 'admin-1' })],
    ] as const) {
      mockQuery.mockClear();
      mockRequirePrincipal.mockResolvedValue(actor);

      await rosterItems(search);

      const athleteReads = (mockQuery.mock.calls as Array<[string, unknown[]]>)
        .map(([sql]) => sql)
        .filter((sql) => sql.includes('pilot.athletes'));

      expect(athleteReads.length).toBeGreaterThan(0);
      for (const sql of athleteReads) {
        expect(sql).toMatch(/and\s+a\.deleted_at\s+is\s+null/i);
      }
    }
  });
});

// The finding was explicit that this is about WHICH ROWS a correctly-authorized
// caller sees, and nothing about who may call. These pin the gate as it stands so
// the row filter cannot be mistaken for a change to it.
describe('the role gate is untouched', () => {
  test('a coach, an organization admin and a legacy admin all still reach the roster', async () => {
    for (const actor of [
      principal(),
      principal({ role: 'organization_admin', accountId: 'admin-1' }),
      principal({ role: 'admin', accountId: 'admin-legacy' }),
    ]) {
      mockRequirePrincipal.mockResolvedValue(actor);

      const response = await GET(makeRequest());

      expect(response.status).toBe(200);
    }
  });

  // Issue #1480 (OD-2026-10-11-007 replaced OD-2026-10-05-024 ruling 2): a
  // coach reaches every athlete of their own gym, so the whole-organization
  // roster is open to a coach too -- still this gym only, still live athletes.
  test('a coach asking for the whole organization gets the live athletes of their own gym', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({ accountId: 'acct-coach-unassigned' }));

    const items = await rosterItems('?scope=organization');

    expect(items.map((item) => item.athlete_id)).toEqual(['ATH-ACTIVE']);
    const athletesCall = mockQuery.mock.calls.find(([sql]) => String(sql).includes('left join pilot.accounts'));
    expect(athletesCall?.[1]).toEqual(['org-1']);
  });

  // Issue #1480 C2 (Q5): every coach of the gym is coach_of_subject, so a
  // child's released portrait reaches a coach who is not the coach of record;
  // "is_mine" still answers only for the coach of record.
  test("a coach who is not the coach of record sees a child's released portrait, and is_mine stays false", async () => {
    mockRequirePrincipal.mockResolvedValue(principal({ accountId: 'acct-coach-unassigned' }));

    const [child] = await rosterItems('?scope=organization');

    expect(child.photo_available).toBe(true);
    expect(child.ring_name).toBe('Sparks');
    expect(child.is_mine).toBe(false);
  });

  test("an organization admin still gets the plate for a child's portrait", async () => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: 'organization_admin', accountId: 'admin-1' }));

    const [child] = await rosterItems('?scope=organization');

    expect(child.photo_available).toBe(false);
    expect(child.ring_name).toBeNull();
  });

  test('a role outside the gate is still refused before any read runs', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: 'parent', accountId: 'parent-1' }));

    const response = await GET(makeRequest());

    expect(response.status).toBe(403);
    expect(mockQuery).not.toHaveBeenCalled();
  });
});

// THE COACH'S PORTRAIT REVIEW LIST (lane PRIV; Jason 2026-12-03 "A: Build the
// coach screen (Recommended)", OD-2026-10-09-002, OD-2026-10-12-016 status
// note Q5). A coach is told which athletes have a portrait waiting, and which
// photograph it is (its photo_uploaded_at, exact), so /coach/portrait-review
// can list them. Nobody else is told, and a portrait in any other state says
// nothing.
describe('portrait_pending_since: which portraits wait for a coach to look and decide', () => {
  const UPLOADED_AT = '2026-12-03 15:04:05.123456+00';

  function profileWith(state: string, extra: Record<string, unknown> = {}) {
    return (_organizationId: string, accountIds: string[]) =>
      Promise.resolve(new Map(accountIds.map((id) => [id, {
        ...releasedPortraitProfile(id),
        photoReviewState: state,
        photoUploadedAt: UPLOADED_AT,
        ...extra,
      }])));
  }

  test('a coach is told a pending portrait is waiting, and which photograph it is', async () => {
    mockGetAccountProfiles.mockImplementation(profileWith('pending_review'));
    mockRequirePrincipal.mockResolvedValue(principal({ accountId: 'acct-coach-unassigned' }));

    const [child] = await rosterItems('?scope=organization');

    expect(child.portrait_pending_since).toBe(UPLOADED_AT);
    // Waiting is not released: the face itself is still not served here.
    expect(child.photo_available).toBe(false);
  });

  test.each(['released', 'blocked'])('a %s portrait is not listed as waiting', async (state) => {
    mockGetAccountProfiles.mockImplementation(profileWith(state));

    const [child] = await rosterItems('?scope=organization');

    expect(child).not.toHaveProperty('portrait_pending_since');
  });

  test('no photograph on file, or a pending row with no upload time, is not listed as waiting', async () => {
    for (const extra of [{ photoBlobPath: null }, { photoUploadedAt: null }]) {
      mockGetAccountProfiles.mockImplementation(profileWith('pending_review', extra));

      const [child] = await rosterItems('?scope=organization');

      expect(child).not.toHaveProperty('portrait_pending_since');
    }
  });

  test('an organization admin is not told: the admin decides from /admin/portrait-review', async () => {
    mockGetAccountProfiles.mockImplementation(profileWith('pending_review'));
    for (const role of ['organization_admin', 'admin'] as const) {
      mockRequirePrincipal.mockResolvedValue(principal({ role, accountId: 'admin-1' }));

      const [child] = await rosterItems('?scope=organization');

      expect(child).not.toHaveProperty('portrait_pending_since');
    }
  });

  test('a withdrawn athlete with a pending portrait is not listed', async () => {
    mockGetAccountProfiles.mockImplementation(profileWith('pending_review'));

    const items = await rosterItems('?scope=organization');

    expect(items.map((item) => item.athlete_id)).toEqual(['ATH-ACTIVE']);
    expect(JSON.stringify(items)).not.toContain('acct-withdrawn');
  });

  // The portrait routes find the subject through getSubjectIdentity, which
  // treats a login marked deleted as nobody (accountNotDeletedSql). A row the
  // coach could never open or decide must not be listed as waiting.
  test.each(['', '?scope=organization'])(
    'a login marked deleted over a live athlete row is nobody here (roster%s)',
    async (search) => {
      mockGetAccountProfiles.mockImplementation(profileWith('pending_review'));
      // The stand-in drops the deleted login from the join only if the route
      // asks for it there, as Postgres would.
      mockQuery.mockImplementation(async (sql: string, params: readonly unknown[] = []) => {
        if (!sql.includes('pilot.athletes')) return [];
        const joinDropsDeletedLogin =
          /on acc\.organization_id = a\.organization_id and acc\.athlete_id = a\.athlete_id\s+and acc\.deleted_at is null/.test(sql);
        return answerAthletesQuery(sql, params).map((row) => (
          'account_id' in row && row.account_id === 'acct-active' && joinDropsDeletedLogin ? { ...row, account_id: null } : row
        ));
      });

      const items = await rosterItems(search);

      // The athlete stays on the roster; the deleted login does not.
      expect(items.map((item) => item.athlete_id)).toEqual(['ATH-ACTIVE']);
      expect(items[0]).not.toHaveProperty('portrait_pending_since');
      expect(JSON.stringify(items)).not.toContain('acct-active');
    },
  );
});
