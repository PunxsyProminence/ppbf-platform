// The goal-overlap route (CAP-C-012, lane GOAL-1, PR GOAL-1b): the named
// pass/fail test of docs/current/GOAL1_PLAN.md section 6.
//
// What runs for real: the route, requireRole, the rules (src/lib/goalOverlap.ts)
// and the link store (goalLinks.ts), whose SQL goes to a fake client that
// records every statement. What is faked: the session, the athlete gate at its
// contract, and the two goal readers. What the database itself answers (a goal
// of another child or gym, or a retired family goal, counts as not open; the
// seat check; the guard) is proved on Postgres in goalLinks.pg.test.ts; here
// the fake gives those answers and the test checks what the route does with
// them: one 404, and nothing written.
import { NextRequest } from 'next/server';

import { GET, POST } from './route';
import { IGNORED_WORDS } from '@/src/lib/goalOverlap';
import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { getGoalsByAthlete, upsertGoal } from '@/src/server/pilot/entities';
import {
  createFamilyGoal,
  createStaffFamilyGoal,
  listFamilyGoalsForStaff,
  updateFamilyGoal,
  updateStaffFamilyGoal,
} from '@/src/server/pilot/familyGoals';
import { requirePrincipal } from '@/src/server/pilot/http';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/access', () => {
  const actual = jest.requireActual('@/src/server/pilot/access');
  return { ...actual, assertActorCanAccessAthlete: jest.fn() };
});

// The readers, and every goal writer, so a call to one would be seen.
jest.mock('@/src/server/pilot/entities', () => ({ getGoalsByAthlete: jest.fn(), upsertGoal: jest.fn() }));
jest.mock('@/src/server/pilot/familyGoals', () => ({
  listFamilyGoalsForStaff: jest.fn(),
  createFamilyGoal: jest.fn(),
  updateFamilyGoal: jest.fn(),
  createStaffFamilyGoal: jest.fn(),
  updateStaffFamilyGoal: jest.fn(),
}));
jest.mock('@/src/server/pilot/achievements', () => ({
  createPersonalGoal: jest.fn(),
  markPersonalGoalReached: jest.fn(),
  undoPersonalGoalReached: jest.fn(),
}));

// Every statement the link store sends, from both query() and a transaction.
const sent: Array<{ sql: string; params: unknown[] }> = [];
let answer: (sql: string, params: unknown[]) => Array<Record<string, unknown>> = () => [];

jest.mock('@/src/server/pilot/db', () => {
  const run = async (sql: string, params: unknown[] = []) => {
    sent.push({ sql, params });
    return { rows: answer(sql, params) };
  };
  return {
    query: jest.fn(async (sql: string, params: unknown[] = []) => (await run(sql, params)).rows),
    withTransaction: jest.fn(async (fn: (client: { query: typeof run }) => Promise<unknown>) => fn({ query: run })),
  };
});

const achievements = jest.requireMock('@/src/server/pilot/achievements') as Record<string, jest.Mock>;
const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockAccess = assertActorCanAccessAthlete as jest.Mock;
const mockAthleteGoals = getGoalsByAthlete as jest.Mock;
const mockFamilyGoals = listFamilyGoalsForStaff as jest.Mock;
const GOAL_WRITERS = [
  upsertGoal, createFamilyGoal, updateFamilyGoal, createStaffFamilyGoal, updateStaffFamilyGoal,
  achievements.createPersonalGoal, achievements.markPersonalGoalReached, achievements.undoPersonalGoalReached,
] as jest.Mock[];

beforeEach(() => {
  jest.resetAllMocks();
  sent.length = 0;
  answer = () => [];
  // resetAllMocks clears the fake db's implementations; put them back.
  const db = jest.requireMock('@/src/server/pilot/db') as { query: jest.Mock; withTransaction: jest.Mock };
  const run = async (sql: string, params: unknown[] = []) => {
    sent.push({ sql, params });
    return { rows: answer(sql, params) };
  };
  db.query.mockImplementation(async (sql: string, params: unknown[] = []) => (await run(sql, params)).rows);
  db.withTransaction.mockImplementation(async (fn: (client: { query: typeof run }) => Promise<unknown>) => fn({ query: run }));
  mockRequirePrincipal.mockResolvedValue(principal('coach'));
  mockAccess.mockResolvedValue(undefined);
  mockAthleteGoals.mockResolvedValue([]);
  mockFamilyGoals.mockResolvedValue([]);
});

afterEach(() => {
  for (const writer of GOAL_WRITERS) expect(writer).not.toHaveBeenCalled();
  // The store writes pilot.goal_links and nothing else.
  for (const { sql } of sent) {
    if (/^\s*(insert|update|delete)/i.test(sql)) expect(sql).toMatch(/^\s*(insert into|update) pilot\.goal_links\b/i);
  }
});

function principal(role: string): PilotPrincipal {
  return {
    accountId: 'acct-coach-1',
    role,
    organizationId: 'org-1',
    athleteId: role === 'athlete' ? 'ath-1' : null,
    sessionToken: 'token',
    authProvider: 'microsoft',
  } as PilotPrincipal;
}

const URL_BASE = 'http://localhost/api/pilot/coach/goal-overlap';
const get = (query = '?athlete_id=ath-1') => GET(new NextRequest(`${URL_BASE}${query}`));
const post = (body: unknown) =>
  POST(new NextRequest(URL_BASE, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }));

// Whole rows as the readers return them, with fields the route must not send.
function athleteGoal(goalId: string, title: string, extra: Record<string, unknown> = {}) {
  return {
    goal_id: goalId, athlete_id: 'ath-1', title, target_date: '2027-01-01', metric: 'SECRET-METRIC',
    status: 'active', category: null, progress_percent: 40, goal_kind: 'smart',
    own_words: 'SECRET-OWN-WORDS', why_it_matters: 'SECRET-WHY', set_by_role: 'athlete',
    reached_at: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', ...extra,
  };
}
function familyGoal(goalId: string, title: string, extra: Record<string, unknown> = {}) {
  return {
    goal_id: goalId, title, support_action: 'SECRET-SUPPORT', target_date: null, state: 'active',
    completed_at: null, set_by: 'A guardian', mine_to_change: false, created_by_account_id: 'acct-guardian-9', ...extra,
  };
}

const FAM_1 = '11111111-1111-4111-8111-111111111111';
const FAM_2 = '22222222-2222-4222-8222-222222222222';
const LINK = '33333333-3333-4333-8333-333333333333';

type Body = { suggested: Array<{ goals: Array<{ goal_id: string }>; pairs: Array<{ reasons: unknown[] }> }>; linked: unknown[] };

async function readOverlaps(): Promise<Body> {
  const response = await get();
  expect(response.status).toBe(200);
  return (await response.json()) as Body;
}

const ids = (body: Body) => body.suggested.map((g) => g.goals.map((x) => x.goal_id).sort());

describe('GET: the rules group goals and say why', () => {
  test('OV-1 same words: an athlete goal and a family goal with the same title', async () => {
    mockAthleteGoals.mockResolvedValue([athleteGoal('g1', 'Make weight!')]);
    mockFamilyGoals.mockResolvedValue([familyGoal(FAM_1, 'make   WEIGHT')]);
    const body = await readOverlaps();
    expect(ids(body)).toEqual([['g1', FAM_1].sort()]);
    expect(body.suggested[0].pairs[0].reasons).toContainEqual({ rule: 'same_words' });
  });

  test('OV-2 shared words: two key words in common', async () => {
    mockAthleteGoals.mockResolvedValue([athleteGoal('g1', 'Faster jab and better footwork'), athleteGoal('g2', 'Footwork drills for my jab', { goal_kind: 'own_words', category: null })]);
    const body = await readOverlaps();
    expect(ids(body)).toEqual([['g1', 'g2']]);
    expect(body.suggested[0].pairs[0].reasons).toEqual([{ rule: 'shared_words', words: ['jab', 'footwork'] }]);
  });

  test('OV-2 shared words: every key word of the shorter title', async () => {
    mockAthleteGoals.mockResolvedValue([athleteGoal('g1', 'Sparring'), athleteGoal('g2', 'Ready for sparring by spring')]);
    const body = await readOverlaps();
    expect(body.suggested[0].pairs[0].reasons).toEqual([{ rule: 'shared_words', words: ['sparring'] }]);
  });

  test('OV-3 same area: two SMART goals in one category', async () => {
    mockAthleteGoals.mockResolvedValue([
      athleteGoal('g1', 'Run two miles', { category: 'Fitness' }),
      athleteGoal('g2', 'Fifty pushups', { category: 'Fitness' }),
    ]);
    const body = await readOverlaps();
    expect(ids(body)).toEqual([['g1', 'g2']]);
    expect(body.suggested[0].pairs[0].reasons).toEqual([{ rule: 'same_area', category: 'Fitness' }]);
  });

  test('one shared key word out of three each does not group', async () => {
    mockAthleteGoals.mockResolvedValue([athleteGoal('g1', 'Faster jab combinations'), athleteGoal('g2', 'Stronger jab defence')]);
    expect((await readOverlaps()).suggested).toEqual([]);
  });

  test('an own-words goal and a family goal never match on category', async () => {
    mockAthleteGoals.mockResolvedValue([athleteGoal('g1', 'Calm before bouts', { goal_kind: 'own_words', category: 'Fitness' })]);
    mockFamilyGoals.mockResolvedValue([familyGoal(FAM_1, 'Sleep nine hours')]);
    expect((await readOverlaps()).suggested).toEqual([]);
  });

  test('completed, reached and done goals are never in a group', async () => {
    mockAthleteGoals.mockResolvedValue([
      athleteGoal('open', 'Make weight'),
      athleteGoal('done-smart', 'Make weight', { status: 'completed' }),
      athleteGoal('reached', 'Make weight', { goal_kind: 'own_words', status: 'completed', reached_at: '2026-12-02T00:00:00Z' }),
    ]);
    mockFamilyGoals.mockResolvedValue([familyGoal(FAM_1, 'Make weight', { state: 'completed', completed_at: '2026-12-03T00:00:00Z' })]);
    expect((await readOverlaps()).suggested).toEqual([]);
  });

  test('the ignored words are plain function words, shown in the module', () => {
    expect(IGNORED_WORDS).toEqual(expect.arrayContaining(['the', 'and', 'for', 'with', 'more', 'get']));
    expect(IGNORED_WORDS).not.toEqual(expect.arrayContaining(['jab']));
  });

  test('a linked group is shown as linked, lead first, and not suggested again', async () => {
    mockAthleteGoals.mockResolvedValue([athleteGoal('g1', 'Make weight'), athleteGoal('g2', 'Make weight')]);
    mockFamilyGoals.mockResolvedValue([familyGoal(FAM_1, 'Make weight')]);
    answer = (sql) => (sql.includes('from pilot.goal_links l')
      ? [{ link_id: LINK, source: 'athlete', goal_id: 'g1', is_lead: false }, { link_id: LINK, source: 'athlete', goal_id: 'g2', is_lead: true }]
      : []);
    const body = (await readOverlaps()) as Body & { linked: Array<{ link_id: string; members: Array<{ goal_id: string; is_lead: boolean }> }> };
    expect(body.linked).toHaveLength(1);
    expect(body.linked[0].members.map((m) => [m.goal_id, m.is_lead])).toEqual([['g2', true], ['g1', false]]);
    expect(Object.keys((body.linked[0].members[0] as unknown as { goal: object }).goal).sort())
      .toEqual(['category', 'goal_id', 'open', 'set_by', 'source', 'title']);
    // The family goal still overlaps the linked ones; g1 and g2 are not paired again.
    expect(body.suggested[0].pairs.every((p) => JSON.stringify(p).includes(FAM_1))).toBe(true);
  });
});

describe('GET: what leaves the server', () => {
  test('named fields only: no why_it_matters, own_words, support_action, metric, progress or account id', async () => {
    mockAthleteGoals.mockResolvedValue([athleteGoal('g1', 'Make weight', { category: 'Boxing' }), athleteGoal('g2', 'Make weight', { goal_kind: 'own_words' })]);
    mockFamilyGoals.mockResolvedValue([familyGoal(FAM_1, 'Make weight')]);
    const response = await get();
    const text = await response.text();
    expect(response.status).toBe(200);
    for (const secret of ['SECRET', 'why_it_matters', 'own_words', 'support_action', 'metric', 'progress', 'acct-', 'account', 'athlete_id', 'mine_to_change']) {
      expect(text).not.toContain(secret);
    }
    const goal = JSON.parse(text).suggested[0].goals[0];
    expect(Object.keys(goal).sort()).toEqual(['category', 'goal_id', 'set_by', 'source', 'title']);
  });

  test('category goes out only for an athlete\'s SMART goal', async () => {
    mockAthleteGoals.mockResolvedValue([
      athleteGoal('g1', 'Make weight', { category: 'Boxing' }),
      athleteGoal('g2', 'Make weight', { goal_kind: 'own_words', category: 'Boxing' }),
    ]);
    const body = (await readOverlaps()) as unknown as { suggested: Array<{ goals: Array<{ goal_id: string; category: string | null }> }> };
    expect(Object.fromEntries(body.suggested[0].goals.map((g) => [g.goal_id, g.category]))).toEqual({ g1: 'Boxing', g2: null });
  });

  test('who set each goal: the athlete, or the family reader\'s own label', async () => {
    mockAthleteGoals.mockResolvedValue([athleteGoal('g1', 'Make weight')]);
    mockFamilyGoals.mockResolvedValue([familyGoal(FAM_1, 'Make weight'), familyGoal(FAM_2, 'Make weight', { set_by: 'Coach Pat' })]);
    const body = (await readOverlaps()) as unknown as { suggested: Array<{ goals: Array<{ goal_id: string; set_by: string }> }> };
    const setBy = Object.fromEntries(body.suggested[0].goals.map((g) => [g.goal_id, g.set_by]));
    expect(setBy).toEqual({ g1: 'The athlete', [FAM_1]: 'A guardian', [FAM_2]: 'Coach Pat' });
  });

  test('the gym is the session\'s, even when the query names another', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('coach'));
    await get('?athlete_id=ath-1&organization_id=org-2');
    expect(mockAthleteGoals).toHaveBeenCalledWith('org-1', 'ath-1', { limit: 200 });
    expect(mockFamilyGoals).toHaveBeenCalledWith('org-1', 'ath-1');
    expect(sent.every((s) => s.params[0] === 'org-1')).toBe(true);
  });
});

// Every role but the coach. The plan names the coach alone (section 4).
const NOT_COACH = ['athlete', 'parent', 'organization_admin', 'admin', 'board', 'platform_owner'];

describe('who may call it', () => {
  beforeEach(() => mockRequirePrincipal.mockResolvedValue(principal('coach')));

  test.each(NOT_COACH)('%s gets 403 on GET and POST, and nothing is read or written', async (role) => {
    mockRequirePrincipal.mockResolvedValue(principal(role));
    expect((await get()).status).toBe(403);
    expect((await post({ athlete_id: 'ath-1', action: 'link', goals: [{ source: 'athlete', goal_id: 'g1' }, { source: 'athlete', goal_id: 'g2' }] })).status).toBe(403);
    expect((await post({ athlete_id: 'ath-1', action: 'unlink', link_id: LINK })).status).toBe(403);
    expect(mockAccess).not.toHaveBeenCalled();
    expect(mockAthleteGoals).not.toHaveBeenCalled();
    expect(mockFamilyGoals).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  test('a coach refused by the athlete gate is refused, and nothing is read or written', async () => {
    const { ForbiddenError } = jest.requireActual('@/src/server/pilot/errors');
    mockAccess.mockRejectedValue(new ForbiddenError('Forbidden: athlete access denied'));
    expect((await get()).status).toBe(403);
    expect((await post({ athlete_id: 'ath-9', action: 'unlink', link_id: LINK })).status).toBe(403);
    expect(mockAccess).toHaveBeenCalledWith(expect.objectContaining({ role: 'coach', organizationId: 'org-1' }), 'ath-9');
    expect(mockAthleteGoals).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  test('a missing athlete_id is a 400 before anything is read', async () => {
    expect((await get('')).status).toBe(400);
    expect((await post({ action: 'unlink', link_id: LINK })).status).toBe(400);
    expect(mockAccess).not.toHaveBeenCalled();
  });
});

describe('POST: a coach links, leads and unlinks', () => {
  beforeEach(() => mockRequirePrincipal.mockResolvedValue(principal('coach')));

  test('link: the gym and the writer are the session\'s, whatever the body says', async () => {
    answer = (sql) => {
      if (sql.includes('athlete_open')) return [{ athlete_open: 1, family_open: 1 }];
      if (/^\s*insert into pilot\.goal_links/.test(sql)) return [{ link_id: LINK }];
      if (sql.includes('from pilot.goal_links l')) {
        return [{ link_id: LINK, source: 'athlete', goal_id: 'g1', is_lead: false }, { link_id: LINK, source: 'family', goal_id: FAM_1, is_lead: false }];
      }
      return [];
    };
    const response = await post({
      athlete_id: 'ath-1', action: 'link', organization_id: 'org-2', account_id: 'acct-other',
      goals: [{ source: 'athlete', goal_id: 'g1' }, { source: 'family', goal_id: FAM_1 }],
    });
    expect(response.status).toBe(200);
    expect((await response.json()).link.link_id).toBe(LINK);
    const inserts = sent.filter((s) => /^\s*insert/.test(s.sql));
    expect(inserts).toHaveLength(2);
    for (const insert of inserts) {
      expect(insert.params[0]).toBe('org-1');
      expect(insert.params[2]).toBe('ath-1');
      expect(insert.params[5]).toBe('acct-coach-1');
    }
    expect(sent.every((s) => s.params.length === 0 || s.params[0] === 'org-1')).toBe(true);
  });

  test.each([
    ['another athlete\'s goal', { source: 'athlete', goal_id: 'sibling-goal' }],
    ['another gym\'s goal', { source: 'athlete', goal_id: 'other-gym-goal' }],
    ['a retired family goal', { source: 'family', goal_id: FAM_2 }],
    ['a goal id that names nothing', { source: 'family', goal_id: 'not-a-uuid' }],
  ])('link with %s is the same 404 and writes nothing', async (_label, foreign) => {
    // The database counts only this athlete's open goals in this gym
    // (goalLinks.pg.test.ts proves each case on Postgres): one short.
    answer = (sql) => (sql.includes('athlete_open') ? [{ athlete_open: 1, family_open: 0 }] : []);
    const response = await post({ athlete_id: 'ath-1', action: 'link', goals: [{ source: 'athlete', goal_id: 'g1' }, foreign] });
    expect(response.status).toBe(404);
    expect((await response.json()).error).toBe('Not found: that goal is not one you can link.');
    expect(sent.filter((s) => /^\s*(insert|update)/.test(s.sql))).toEqual([]);
  });

  test('lead: names the session\'s gym and writer', async () => {
    answer = (sql) => {
      if (sql.includes('from pilot.goal_links l')) {
        return [{ link_id: LINK, source: 'athlete', goal_id: 'g1', is_lead: true }, { link_id: LINK, source: 'athlete', goal_id: 'g2', is_lead: false }];
      }
      if (/^\s*update/.test(sql) && sql.includes('is_lead = true')) return [{ member_id: 'm1' }];
      return [];
    };
    const response = await post({ athlete_id: 'ath-1', action: 'lead', link_id: LINK, goal: { source: 'athlete', goal_id: 'g1' } });
    expect(response.status).toBe(200);
    const updates = sent.filter((s) => /^\s*update/.test(s.sql));
    expect(updates.length).toBeGreaterThan(0);
    for (const update of updates) expect(update.params.slice(0, 4)).toEqual(['org-1', 'ath-1', LINK, 'acct-coach-1']);
  });

  test('unlink: stamps the link ended, deletes nothing', async () => {
    answer = (sql) => (/^\s*update/.test(sql) ? [{ member_id: 'm1' }, { member_id: 'm2' }] : []);
    const response = await post({ athlete_id: 'ath-1', action: 'unlink', link_id: LINK });
    expect(response.status).toBe(200);
    const updates = sent.filter((s) => /^\s*update/.test(s.sql));
    expect(updates).toHaveLength(1);
    expect(updates[0].sql).toContain('unlinked_at = now()');
    expect(updates[0].params).toEqual(['org-1', 'ath-1', LINK, 'acct-coach-1']);
    expect(sent.some((s) => /delete/i.test(s.sql))).toBe(false);
  });

  test('unlink of a link that is not this athlete\'s live link is a 404', async () => {
    const response = await post({ athlete_id: 'ath-1', action: 'unlink', link_id: LINK });
    expect(response.status).toBe(404);
  });

  test('a body that is not JSON is a 400 and writes nothing', async () => {
    const response = await POST(new NextRequest(URL_BASE, { method: 'POST', body: '{not json', headers: { 'content-type': 'application/json' } }));
    expect(response.status).toBe(400);
    expect(mockAccess).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  test('an unknown action is a 400 and writes nothing', async () => {
    expect((await post({ athlete_id: 'ath-1', action: 'merge', goals: [] })).status).toBe(400);
    expect(sent).toEqual([]);
  });
});
