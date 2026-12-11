import { NextRequest } from 'next/server';

import { resolveDevelopmentBlockTarget } from '@/src/server/pilot/athleteDevelopmentBlockTargets';
import { GET } from './route';
import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import {
  FAMILY_VISIBLE_OBJECTIVE_STATUSES,
  OBJECTIVE_STATUSES,
  listObjectivesForBlock,
} from '@/src/server/pilot/athleteDevelopmentBlockObjectives';
import { DEVELOPMENT_BLOCK_STATUSES, listDevelopmentBlocksForAthlete } from '@/src/server/pilot/athleteDevelopmentBlocks';
import { getCoachDisplayName } from '@/src/server/pilot/achievements';
import { requirePrincipal } from '@/src/server/pilot/http';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

/*
 * The family-facing read: an athlete's own development blocks, and a
 * guardian's view of their child's.
 *
 * Owner decision 2026-08-28: everything, verbatim, including the
 * nutrition_body_composition domain. No domain is hidden and no word is
 * changed. What IS cut, since, is by status: a family is sent active and
 * completed blocks (OD-2026-10-08-006) and, inside them, active and completed
 * objectives (OD-2026-10-09-004) -- see "which blocks a family sees" and
 * "which objectives a family sees" below. Beyond that cut, the assertions
 * here are about the three ways a read-only family surface can still be
 * wrong:
 *
 *   1. an athlete reading a subject that is not themselves. The athlete arm
 *      takes the id from the SESSION and never from the query string, so this
 *      file proves the parameter is ignored rather than validated.
 *   2. a guardian reading a child they are not linked to. Delegated to
 *      assertActorCanAccessAthlete, and proven here to be called BEFORE any
 *      row is read.
 *   3. a verb existing that should not. There is no POST and no PATCH, and a
 *      test says so rather than leaving it to be noticed.
 *
 * The relationship rules themselves are proven against real rows in
 * athleteDevelopmentBlocks.pg.test.ts and softDeletedAthleteAccess.pg.test.ts.
 * Nothing here re-asserts them with mocks.
 */

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/access', () => {
  const actual = jest.requireActual('@/src/server/pilot/access');
  return { ...actual, assertActorCanAccessAthlete: jest.fn() };
});

jest.mock('@/src/server/pilot/athleteDevelopmentBlocks', () => {
  const actual = jest.requireActual('@/src/server/pilot/athleteDevelopmentBlocks');
  return { ...actual, listDevelopmentBlocksForAthlete: jest.fn() };
});

jest.mock('@/src/server/pilot/athleteDevelopmentBlockObjectives', () => {
  const actual = jest.requireActual('@/src/server/pilot/athleteDevelopmentBlockObjectives');
  return { ...actual, listObjectivesForBlock: jest.fn() };
});

/* Mocked for the same reason the coach route's test mocks it: the real one
   reaches pilot.accounts, and this file has no database. What it resolves FROM
   is achievements.ts's decision and is tested there. */
jest.mock('@/src/server/pilot/achievements', () => {
  const actual = jest.requireActual('@/src/server/pilot/achievements');
  return { ...actual, getCoachDisplayName: jest.fn() };
});

/* The event a block names (16E-F4). Resolved from pilot.external_competitions /
   wrestling_league_events, which this file has no database for; the resolver's
   own queries are tested in athleteDevelopmentBlockTargets*.test.ts. */
jest.mock('@/src/server/pilot/athleteDevelopmentBlockTargets', () => {
  const actual = jest.requireActual('@/src/server/pilot/athleteDevelopmentBlockTargets');
  return { ...actual, resolveDevelopmentBlockTarget: jest.fn() };
});

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockResolveTarget = resolveDevelopmentBlockTarget as jest.Mock;
const mockCoachName = getCoachDisplayName as jest.Mock;
const mockAssertAccess = assertActorCanAccessAthlete as jest.Mock;
const mockListBlocks = listDevelopmentBlocksForAthlete as jest.Mock;
const mockListObjectives = listObjectivesForBlock as jest.Mock;

beforeEach(() => {
  mockCoachName.mockResolvedValue('Coach J Rivera');
  mockResolveTarget.mockResolvedValue(null);
});

afterEach(() => {
  jest.clearAllMocks();
});

function principal(overrides: Partial<PilotPrincipal> = {}): PilotPrincipal {
  return {
    accountId: 'acct-athlete-a',
    role: 'athlete',
    organizationId: 'org-1',
    athleteId: 'ath-1',
    sessionToken: 'token',
    authProvider: 'microsoft',
    ...overrides,
  } as PilotPrincipal;
}

function block(overrides: Record<string, unknown> = {}) {
  return {
    organization_id: 'org-1',
    block_id: 'blk-1',
    athlete_id: 'ath-1',
    title: 'Winter technical block',
    training_emphasis: 'Guard recovery off the jab.',
    starts_on: '2026-09-01',
    ends_on: '2026-10-13',
    // 'active', not 'draft': a draft never reaches a family (see "which
    // blocks a family sees" below), so a fixture the family reads is live.
    status: 'active',
    created_by_account_id: 'acct-coach-a',
    created_at: '2026-08-28T00:00:00.000Z',
    updated_at: '2026-08-28T00:00:00.000Z',
    ...overrides,
  };
}

function objective(overrides: Record<string, unknown> = {}) {
  return {
    organization_id: 'org-1',
    objective_id: 'obj-1',
    block_id: 'blk-1',
    domain: 'technical',
    objective: 'Jab off the back foot under pressure, not just off the front.',
    // 'active', not 'draft', for the same reason as the block above: a draft
    // objective never reaches a family (see "which objectives a family sees").
    status: 'active',
    created_by_account_id: 'acct-coach-a',
    created_at: '2026-08-28T00:00:00.000Z',
    updated_at: '2026-08-28T00:00:00.000Z',
    ...overrides,
  };
}

const getRequest = (query = '') =>
  new NextRequest(`http://localhost/api/pilot/athlete/development-blocks${query}`);

describe('who may reach this route', () => {
  test.each(['athlete', 'parent'])('the %s role is served', async (role) => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: role as PilotPrincipal['role'] }));
    mockAssertAccess.mockResolvedValue(undefined);
    mockListBlocks.mockResolvedValue([]);

    const response = await GET(getRequest(role === 'parent' ? '?athlete_id=ath-1' : ''));

    expect(response.status).toBe(200);
  });

  test.each(['coach', 'organization_admin', 'admin', 'volunteer', 'staff', 'board', 'platform_owner'])(
    'the %s role is refused, and nothing is read',
    async (role) => {
      /* Staff are not refused because they may not see a block -- a coach
         plainly may, and does, on their own route. They are refused because
         this is the FAMILY's view of the plan, and a surface that serves
         everybody is a surface whose audience nobody can state. Keeping the
         two apart is what lets each say plainly who it is for. */
      mockRequirePrincipal.mockResolvedValue(principal({ role: role as PilotPrincipal['role'] }));

      const response = await GET(getRequest('?athlete_id=ath-1'));

      expect(response.status).toBe(403);
      expect(mockAssertAccess).not.toHaveBeenCalled();
      expect(mockListBlocks).not.toHaveBeenCalled();
    },
  );

  test('the route offers no way to write, at all', () => {
    /* Not a gated POST -- no POST. Reading is not writing: an athlete marking
       their own block 'completed' is the coach judgment this table refuses to
       compute, and a guardian editing a coach's plan is not in the gym's
       authority model. The data layer would refuse both; this offers no verb
       to refuse. */
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const handlers = require('./route');
    expect(typeof handlers.GET).toBe('function');
    expect(handlers.POST).toBeUndefined();
    expect(handlers.PATCH).toBeUndefined();
    expect(handlers.PUT).toBeUndefined();
    expect(handlers.DELETE).toBeUndefined();
  });
});

describe('an athlete reads their own plan', () => {
  test('the subject is the session\'s athlete, and the blocks come back whole', async () => {
    mockRequirePrincipal.mockResolvedValue(principal());
    mockAssertAccess.mockResolvedValue(undefined);
    mockListBlocks.mockResolvedValue([block()]);
    mockListObjectives.mockResolvedValue([objective()]);

    const payload = await (await GET(getRequest())).json();

    expect(mockAssertAccess).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: 'acct-athlete-a', role: 'athlete' }),
      'ath-1',
    );
    expect(payload.blocks).toHaveLength(1);
    expect(payload.blocks[0].block_id).toBe('blk-1');
    expect(payload.blocks[0].objectives).toHaveLength(1);
  });

  test('an athlete_id in the query string is IGNORED, not validated', async () => {
    /* The difference matters. A validated parameter is a check that can be
       written wrong, skipped, or made permissive later; an ignored one has no
       path to being trusted at all. An athlete asking for a sibling's plan
       gets their own, and the sibling's id reaches nothing. */
    mockRequirePrincipal.mockResolvedValue(principal({ athleteId: 'ath-1' }));
    mockAssertAccess.mockResolvedValue(undefined);
    mockListBlocks.mockResolvedValue([]);

    await GET(getRequest('?athlete_id=ath-sibling'));

    expect(mockAssertAccess).toHaveBeenCalledWith(expect.anything(), 'ath-1');
    expect(mockListBlocks).toHaveBeenCalledWith(expect.anything(), 'ath-1');
    expect(JSON.stringify(mockListBlocks.mock.calls)).not.toContain('ath-sibling');
  });

  test('an athlete account with no athlete record is told so, and reads nothing', async () => {
    // A provisioning fault, not a request fault: there is no record to show
    // and no id worth guessing at.
    mockRequirePrincipal.mockResolvedValue(principal({ athleteId: null }));

    const response = await GET(getRequest());

    expect(response.status).toBe(400);
    expect(mockAssertAccess).not.toHaveBeenCalled();
    expect(mockListBlocks).not.toHaveBeenCalled();
  });
});

describe('a guardian reads their child\'s plan', () => {
  test('the named child is put through the access gate before any row is read', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({
      accountId: 'acct-parent-a', role: 'parent', athleteId: null,
    }));
    mockAssertAccess.mockResolvedValue(undefined);
    mockListBlocks.mockResolvedValue([]);

    await GET(getRequest('?athlete_id=ath-1'));

    expect(mockAssertAccess).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'parent', accountId: 'acct-parent-a' }),
      'ath-1',
    );
  });

  test('a child they are not linked to is refused, and nothing is read', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: 'parent', athleteId: null }));
    mockAssertAccess.mockRejectedValue(new Error('Forbidden: parent not linked to athlete'));

    const response = await GET(getRequest('?athlete_id=ath-not-mine'));

    expect(response.status).toBe(403);
    expect(mockListBlocks).not.toHaveBeenCalled();
  });

  test('naming no child is a 400, not a silent read of somebody', async () => {
    // A parent may hold links to several children, so there is no sensible
    // default and picking one would be inventing an answer.
    mockRequirePrincipal.mockResolvedValue(principal({ role: 'parent', athleteId: null }));

    const response = await GET(getRequest());

    expect(response.status).toBe(400);
    expect(mockAssertAccess).not.toHaveBeenCalled();
    expect(mockListBlocks).not.toHaveBeenCalled();
  });
});

/* A-Q20 "Only active/completed" + PLAN-4 "Both athlete and parent"
   (OD-2026-10-08-006): a draft is still the coach's; a cancelled block was
   taken back. The cut is the same for the athlete and the guardian, and it
   happens before any objective is read. */
describe('which blocks a family sees', () => {
  test.each(['athlete', 'parent'])('the %s is shown active and completed blocks only, and no objectives are read for the rest', async (role) => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: role as PilotPrincipal['role'] }));
    mockAssertAccess.mockResolvedValue(undefined);
    mockListBlocks.mockResolvedValue([
      block({ block_id: 'blk-draft', status: 'draft' }),
      block({ block_id: 'blk-active', status: 'active' }),
      block({ block_id: 'blk-done', status: 'completed' }),
      block({ block_id: 'blk-cancelled', status: 'cancelled' }),
    ]);
    mockListObjectives.mockImplementation(async (_actor: unknown, blockId: string) => [
      objective({ objective_id: `obj-${blockId}`, block_id: blockId }),
    ]);

    const payload = await (await GET(getRequest(role === 'parent' ? '?athlete_id=ath-1' : ''))).json();

    expect(payload.blocks.map((row: { block_id: string; status: string }) => [row.block_id, row.status])).toEqual([
      ['blk-active', 'active'],
      ['blk-done', 'completed'],
    ]);
    expect(mockListObjectives.mock.calls.map((call) => call[1])).toEqual(['blk-active', 'blk-done']);
  });

  test('every status the store knows is either shown or cut -- a new status is a decision, not a leak', async () => {
    mockRequirePrincipal.mockResolvedValue(principal());
    mockAssertAccess.mockResolvedValue(undefined);
    mockListBlocks.mockResolvedValue(
      DEVELOPMENT_BLOCK_STATUSES.map((status) => block({ block_id: `blk-${status}`, status })),
    );
    mockListObjectives.mockResolvedValue([]);

    const payload = await (await GET(getRequest())).json();

    expect(payload.blocks.map((row: { status: string }) => row.status).sort()).toEqual(['active', 'completed']);
    expect(DEVELOPMENT_BLOCK_STATUSES).toEqual(['draft', 'active', 'completed', 'cancelled']);
  });
});

/* OD-2026-10-09-004 "Hide them (Recommended)": inside a block a family may
   read, athletes and parents see only active and completed objectives. The
   store is mocked here and hands back every status ON PURPOSE -- these prove
   the route's own cut, so the response does not depend on the store having
   made it. The store's cut is proven against real rows in
   athleteDevelopmentBlockObjectives.pg.test.ts. */
describe('which objectives a family sees', () => {
  const mixedObjectives = (blockId: string) => [
    objective({ objective_id: `${blockId}-draft`, block_id: blockId, status: 'draft', objective: 'DRAFT WORDS' }),
    objective({ objective_id: `${blockId}-active`, block_id: blockId, status: 'active' }),
    objective({ objective_id: `${blockId}-done`, block_id: blockId, status: 'completed' }),
    objective({ objective_id: `${blockId}-cancelled`, block_id: blockId, status: 'cancelled', objective: 'CANCELLED WORDS' }),
  ];

  test.each(['athlete', 'parent'])('the %s never receives a draft or cancelled objective, in an active block or a completed one', async (role) => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: role as PilotPrincipal['role'] }));
    mockAssertAccess.mockResolvedValue(undefined);
    mockListBlocks.mockResolvedValue([
      block({ block_id: 'blk-active', status: 'active' }),
      block({ block_id: 'blk-done', status: 'completed' }),
    ]);
    mockListObjectives.mockImplementation(async (_actor: unknown, blockId: string) => mixedObjectives(blockId));

    const response = await GET(getRequest(role === 'parent' ? '?athlete_id=ath-1' : ''));
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.blocks.map((row: { block_id: string; objectives: Array<{ objective_id: string; status: string }> }) => [
      row.block_id,
      row.objectives.map((item) => [item.objective_id, item.status]),
    ])).toEqual([
      ['blk-active', [['blk-active-active', 'active'], ['blk-active-done', 'completed']]],
      ['blk-done', [['blk-done-active', 'active'], ['blk-done-done', 'completed']]],
    ]);
    // Nothing of a hidden objective travels: not its id, its status or its words.
    const serialized = JSON.stringify(payload);
    for (const hidden of ['-draft', '-cancelled', '"draft"', '"cancelled"', 'DRAFT WORDS', 'CANCELLED WORDS']) {
      expect(serialized).not.toContain(hidden);
    }
  });

  test.each(['athlete', 'parent'])('for the %s a block whose objectives are all draft or cancelled is still shown, with none', async (role) => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: role as PilotPrincipal['role'] }));
    mockAssertAccess.mockResolvedValue(undefined);
    mockListBlocks.mockResolvedValue([block()]);
    mockListObjectives.mockResolvedValue([
      objective({ objective_id: 'obj-draft', status: 'draft' }),
      objective({ objective_id: 'obj-cancelled', status: 'cancelled' }),
    ]);

    const payload = await (await GET(getRequest(role === 'parent' ? '?athlete_id=ath-1' : ''))).json();

    expect(payload.blocks).toHaveLength(1);
    expect(payload.blocks[0].block_id).toBe('blk-1');
    expect(payload.blocks[0].objectives).toEqual([]);
  });

  test('every objective status the store knows is either shown or cut -- a new status is a decision, not a leak', async () => {
    mockRequirePrincipal.mockResolvedValue(principal());
    mockAssertAccess.mockResolvedValue(undefined);
    mockListBlocks.mockResolvedValue([block()]);
    mockListObjectives.mockResolvedValue(
      OBJECTIVE_STATUSES.map((status) => objective({ objective_id: `obj-${status}`, status })),
    );

    const payload = await (await GET(getRequest())).json();

    expect(payload.blocks[0].objectives.map((row: { status: string }) => row.status).sort())
      .toEqual(['active', 'completed']);
    expect(OBJECTIVE_STATUSES).toEqual(['draft', 'active', 'completed', 'cancelled']);
    expect(FAMILY_VISIBLE_OBJECTIVE_STATUSES).toEqual(['active', 'completed']);
  });
});

describe('what the family actually sees', () => {
  test('the coach\'s words arrive verbatim, and body composition is not withheld', async () => {
    /* THE OWNER DECISION, ASSERTED. 2026-08-28: everything, verbatim. If a
       later change starts filtering domains, softening text, or dropping the
       tenth domain from this response, this fails and names it. */
    mockRequirePrincipal.mockResolvedValue(principal());
    mockAssertAccess.mockResolvedValue(undefined);
    mockListBlocks.mockResolvedValue([block({
      training_emphasis: '  Stop backing straight up when the pressure comes.  ',
    })]);
    mockListObjectives.mockResolvedValue([
      objective({ objective_id: 'obj-1', domain: 'technical' }),
      objective({
        objective_id: 'obj-2',
        domain: 'nutrition_body_composition',
        objective: 'Eat a real breakfast before morning conditioning.',
      }),
    ]);

    const payload = await (await GET(getRequest())).json();

    expect(payload.blocks[0].training_emphasis)
      .toBe('  Stop backing straight up when the pressure comes.  ');
    expect(payload.blocks[0].objectives.map((row: { domain: string }) => row.domain))
      .toEqual(['technical', 'nutrition_body_composition']);
    expect(payload.blocks[0].objectives[1].objective)
      .toBe('Eat a real breakfast before morning conditioning.');
  });

  test('every block carries its own objectives, in one response', async () => {
    // A family view is small and read once. Attaching them here means a
    // screen does not make a request per block the way an authoring panel
    // does -- and means a partial render can never show a block with its
    // objectives still missing.
    mockRequirePrincipal.mockResolvedValue(principal());
    mockAssertAccess.mockResolvedValue(undefined);
    mockListBlocks.mockResolvedValue([
      block({ block_id: 'blk-1' }),
      block({ block_id: 'blk-2' }),
    ]);
    mockListObjectives.mockImplementation(async (_actor: unknown, blockId: string) => [
      objective({ objective_id: `obj-${blockId}`, block_id: blockId }),
    ]);

    const payload = await (await GET(getRequest())).json();

    expect(mockListObjectives).toHaveBeenCalledTimes(2);
    expect(payload.blocks.map((b: { objectives: Array<{ objective_id: string }> }) =>
      b.objectives[0].objective_id)).toEqual(['obj-blk-1', 'obj-blk-2']);
  });

  test('nothing computed reaches the family', async () => {
    /* Sharper here than on the coach's own surface. "Three of five completed"
       shown to a CHILD is a score about that child, produced by arithmetic
       rather than by a coach. */
    mockRequirePrincipal.mockResolvedValue(principal());
    mockAssertAccess.mockResolvedValue(undefined);
    mockListBlocks.mockResolvedValue([block()]);
    mockListObjectives.mockResolvedValue([
      objective({ objective_id: 'obj-1', status: 'completed' }),
      objective({ objective_id: 'obj-2', status: 'active' }),
    ]);

    const payload = await (await GET(getRequest())).json();

    expect(Object.keys(payload).sort()).toEqual(['blocks', 'ok']);
    const serialized = JSON.stringify(payload);
    for (const forbidden of [
      'completed_count', 'percent', 'progress', 'score', 'rating', 'grade',
      'adherence', 'compliance', 'readiness', 'on_track',
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  test('a family receives exactly these fields, and no stored column beyond them', async () => {
    /* A forbidden-substring sweep catches the words we thought of. This
       catches the ones we did not: a new column on either table reaches this
       response the moment it exists unless someone changes this list, which
       is the point of pinning the set rather than a denylist. The coach route
       has held its blocks key set exactly this way since it shipped; the
       surface that serves MINORS was the one without it. */
    mockRequirePrincipal.mockResolvedValue(principal());
    mockAssertAccess.mockResolvedValue(undefined);
    mockListBlocks.mockResolvedValue([block()]);
    mockListObjectives.mockResolvedValue([objective()]);

    const payload = await (await GET(getRequest())).json();

    expect(Object.keys(payload.blocks[0]).sort()).toEqual([
      'block_id', 'created_by_name', 'ends_on', 'objectives', 'starts_on',
      'status', 'target', 'title', 'training_emphasis',
    ]);
    expect(Object.keys(payload.blocks[0].objectives[0]).sort()).toEqual([
      'domain', 'objective', 'objective_id', 'status',
    ]);
  });

  test('no staff account id and no tenancy id reach a family', async () => {
    /* The response used to spread the stored row, so created_by_account_id,
       organization_id, created_at and updated_at all travelled to an athlete
       or a parent. Neither screen rendered them -- and a page not rendering a
       field is not the same as a family not receiving it; the id sat in the
       JSON one devtools panel away.

       DevelopmentBlockPlanView's header already called this out in so many
       words: an account id "is not a name, and printing a raw staff
       identifier to a family is a leak dressed as attribution". This asserts
       the response agrees with the component that reads it.

       Both fixtures carry acct-coach-a and org-1, so this fails loudly if the
       projection is ever replaced by a spread again. */
    mockRequirePrincipal.mockResolvedValue(principal());
    mockAssertAccess.mockResolvedValue(undefined);
    mockListBlocks.mockResolvedValue([block()]);
    mockListObjectives.mockResolvedValue([objective()]);

    const serialized = JSON.stringify(await (await GET(getRequest())).json());

    expect(serialized).not.toContain('acct-coach-a');
    expect(serialized).not.toContain('created_by_account_id');
    expect(serialized).not.toContain('organization_id');
    expect(serialized).not.toContain('created_at');
    expect(serialized).not.toContain('updated_at');
    // The coach's words themselves are untouched by the projection -- the
    // owner decision of 2026-08-28 was about these, and they are all here.
    expect(serialized).toContain('Guard recovery off the jab.');
    expect(serialized).toContain('Jab off the back foot under pressure');
  });
});

/*
 * NAMING THE COACH TO A FAMILY -- owner decision, 2026-08-28.
 *
 * Both family screens already told a reader that a plan reading wrong "is a
 * conversation with the coach". Naming no coach made that a dead end, so the
 * name now travels. The id still does not, and these hold that line: the
 * decision was to name a person, not to undo the projection above.
 */
describe('who wrote the plan', () => {
  test('a family is given the coach by name', async () => {
    mockRequirePrincipal.mockResolvedValue(principal());
    mockAssertAccess.mockResolvedValue(undefined);
    mockListBlocks.mockResolvedValue([block()]);
    mockListObjectives.mockResolvedValue([]);

    const payload = await (await GET(getRequest())).json();

    expect(payload.blocks[0].created_by_name).toBe('Coach J Rivera');
  });

  test('the name is resolved in the principal\'s organization, never a supplied one', async () => {
    /* A guardian names WHICH CHILD in the query string. Nothing in that string
       may choose which gym a name is looked up in. */
    mockRequirePrincipal.mockResolvedValue(
      principal({ role: 'parent', athleteId: undefined, organizationId: 'org-1' }),
    );
    mockAssertAccess.mockResolvedValue(undefined);
    mockListBlocks.mockResolvedValue([block()]);
    mockListObjectives.mockResolvedValue([]);

    await GET(getRequest('?athlete_id=ath-9&organization_id=org-evil'));

    expect(mockCoachName).toHaveBeenCalledWith('org-1', 'acct-coach-a');
  });

  test('the name is resolved once per distinct author, not once per block', async () => {
    /* A family reading a run of blocks is usually reading one coach over and
       over. The naive per-row lookup issues the same query a dozen times for
       one answer; dropping the dedupe reds this case alone. */
    mockRequirePrincipal.mockResolvedValue(principal());
    mockAssertAccess.mockResolvedValue(undefined);
    mockListBlocks.mockResolvedValue([
      block({ block_id: 'blk-1', created_by_account_id: 'acct-coach-a' }),
      block({ block_id: 'blk-2', created_by_account_id: 'acct-coach-a' }),
      block({ block_id: 'blk-3', created_by_account_id: 'acct-coach-b' }),
    ]);
    mockListObjectives.mockResolvedValue([]);

    await GET(getRequest());

    expect(mockCoachName).toHaveBeenCalledTimes(2);
  });

  test('an unresolved name falls back to a phrase, never to an account id', async () => {
    /* THE DIFFERENCE FROM THE COACH'S OWN SURFACE, and it is deliberate. That
       one falls back to the id, because for staff an ugly true string beats a
       blank byline. A family is exactly who must not be shown an identifier,
       so the floor here is a phrase. getCoachDisplayName's own floor is
       already 'Your coach'; this covers the case where the map lookup itself
       misses, which is the path that could have reached for the id. */
    mockRequirePrincipal.mockResolvedValue(principal());
    mockAssertAccess.mockResolvedValue(undefined);
    mockListBlocks.mockResolvedValue([block()]);
    mockListObjectives.mockResolvedValue([]);
    mockCoachName.mockResolvedValue('Your coach');

    const payload = await (await GET(getRequest())).json();
    const serialized = JSON.stringify(payload);

    expect(payload.blocks[0].created_by_name).toBe('Your coach');
    expect(serialized).not.toContain('acct-');
  });

  test('naming the coach did not put the account id back in the payload', async () => {
    // The one regression this slice could cause, asserted directly.
    mockRequirePrincipal.mockResolvedValue(principal());
    mockAssertAccess.mockResolvedValue(undefined);
    mockListBlocks.mockResolvedValue([block()]);
    mockListObjectives.mockResolvedValue([objective()]);

    const serialized = JSON.stringify(await (await GET(getRequest())).json());

    expect(serialized).not.toContain('acct-coach-a');
    expect(serialized).not.toContain('created_by_account_id');
  });
});

describe('the event a block is preparing for (ADULTCOACH-1, 16E-F4)', () => {
  const TARGET = {
    kind: 'competition',
    id: 'comp-1',
    name: 'Regional Open',
    date: '2026-11-14',
    location: 'Harbor Hall',
    sanctioning_body: 'State Association',
    status: 'planned',
  };

  test.each(['athlete', 'parent'])('the %s reads the target of a block, named field by field, in their own organization', async (role) => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: role as PilotPrincipal['role'] }));
    mockAssertAccess.mockResolvedValue(undefined);
    mockListBlocks.mockResolvedValue([block({ target_competition_id: 'comp-1', target_wrestling_event_id: null })]);
    mockListObjectives.mockResolvedValue([]);
    mockResolveTarget.mockResolvedValue(TARGET);

    const payload = await (await GET(getRequest(role === 'parent' ? '?athlete_id=ath-1' : ''))).json();

    expect(mockResolveTarget).toHaveBeenCalledWith('org-1', expect.objectContaining({ block_id: 'blk-1' }));
    // No id of the event and no other key travels.
    expect(payload.blocks[0].target).toEqual({
      kind: 'competition',
      name: 'Regional Open',
      date: '2026-11-14',
      location: 'Harbor Hall',
      sanctioning_body: 'State Association',
      status: 'planned',
    });
  });

  test('a failed target lookup still returns the plan, without the event, and says so (21B-F2)', async () => {
    mockRequirePrincipal.mockResolvedValue(principal());
    mockAssertAccess.mockResolvedValue(undefined);
    mockListBlocks.mockResolvedValue([
      block({ block_id: 'blk-1', target_competition_id: 'comp-1', target_wrestling_event_id: null }),
      block({ block_id: 'blk-2' }),
    ]);
    mockListObjectives.mockResolvedValue([]);
    mockResolveTarget.mockRejectedValueOnce(new Error('db down'));
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
    const response = await GET(getRequest());
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.blocks.map((b: { block_id: string }) => b.block_id)).toEqual(['blk-1', 'blk-2']);
    expect(payload.blocks[0].target).toBeNull();
    expect(payload.blocks[0].target_unreadable).toBe(true);
    // Only the block whose lookup failed says so.
    expect('target_unreadable' in payload.blocks[1]).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  test('a block that names no event carries target: null', async () => {
    mockRequirePrincipal.mockResolvedValue(principal());
    mockAssertAccess.mockResolvedValue(undefined);
    mockListBlocks.mockResolvedValue([block()]);
    mockListObjectives.mockResolvedValue([]);

    const payload = await (await GET(getRequest())).json();

    expect(payload.blocks[0].target).toBeNull();
  });
});
