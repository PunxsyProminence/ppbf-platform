// API authorization audit, 2026-12-24 (docs/current/API_AUTHZ_AUDIT_2026-12-24.md).
//
// F-11 (CRITICAL, fixed). GET /api/pilot/achievements/mentorships admits
// athlete and parent, checks that the caller may read the athlete asked
// about, and before the fix answered with the whole pairing row. That row
// carries, for the OTHER child of the pairing: the athlete id, the full name,
// and the coach's free-text note (MENTORSHIP_SELECT, achievements.ts). The family screen shows the
// other child's name and the dates only (AthleteAchievements.tsx); it never
// shows the note and uses the ids only to tell which side its own child is on.
//
// The audit left the name with the owner. He has since ruled (2026-12-24 and
// 2026-12-26): a family sees no name for the other child until staff confirm
// one. So the case now asserts that the recorded name does not reach a family.
//
// FIXED on main by PR #3007 (App Overwatch, option A). The case was written
// as `test.failing` while the hole was open; with the fix merged it passes,
// so it is now an ordinary test and stays as the regression check.

import { NextRequest } from 'next/server';

import { GET } from './route';
import { listMentorshipsForAthlete } from '@/src/server/pilot/achievements';
import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { requirePrincipal } from '@/src/server/pilot/http';

jest.mock('@/src/server/pilot/achievements', () => ({
  ...jest.requireActual('@/src/server/pilot/achievements'),
  listMentorshipsForAthlete: jest.fn(),
}));
jest.mock('@/src/server/pilot/access', () => ({
  ...jest.requireActual('@/src/server/pilot/access'),
  assertActorCanAccessAthlete: jest.fn(),
}));
jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requirePrincipal: jest.fn(),
}));
// No name is confirmed here; nameForFamilies.pg.test.ts covers a confirmed one.
jest.mock('@/src/server/pilot/nameForFamilies', () => ({ confirmedNamesForFamilies: jest.fn(async () => new Map()) }));
jest.mock('@/src/server/pilot/audit', () => ({ writePilotAuditEvent: jest.fn() }));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockList = listMentorshipsForAthlete as jest.Mock;
const mockAccess = assertActorCanAccessAthlete as jest.Mock;

// The row the helper returns: the caller's child (ath-own) is the mentee, the
// other family's child (ath-other) is the mentor. Made-up values only.
const PAIRING = {
  mentorship_id: 'm-1',
  mentor_athlete_id: 'ath-other',
  mentor_name: 'Other Child',
  mentee_athlete_id: 'ath-own',
  mentee_name: 'Own Child',
  started_on: '2026-12-01',
  ended_on: null,
  note: 'coach-only pairing note',
};

function as(role: 'parent' | 'athlete' | 'coach'): void {
  mockRequirePrincipal.mockResolvedValue({
    accountId: 'acct-1',
    role,
    organizationId: 'org-a',
    athleteId: role === 'athlete' ? 'ath-own' : null,
  });
}

function read(): Promise<Response> {
  return GET(new NextRequest('http://localhost/api/pilot/achievements/mentorships?athlete_id=ath-own'));
}

beforeEach(() => {
  jest.clearAllMocks();
  mockAccess.mockResolvedValue(undefined);
  mockList.mockResolvedValue([{ ...PAIRING }]);
});

// Controls. The same read, answered 200 from the session gym after the
// athlete check; and a coach, who reaches both athletes, keeps the whole row.
test('control: a parent reading their own child is answered 200, for the session gym, after the athlete check', async () => {
  as('parent');
  const response = await read();
  expect(response.status).toBe(200);
  expect(mockAccess).toHaveBeenCalledWith(expect.objectContaining({ role: 'parent' }), 'ath-own');
  expect(mockList).toHaveBeenCalledWith('org-a', 'ath-own');
  expect((await response.json()).items).toHaveLength(1);
});

test('control: a coach keeps the whole pairing row', async () => {
  as('coach');
  const body = await (await read()).json();
  expect(body.items[0]).toMatchObject({ mentor_athlete_id: 'ath-other', note: 'coach-only pairing note' });
});

describe.each(['parent', 'athlete'] as const)('as %s', (role) => {
  test("F-11: a family is not sent the other child's athlete id, recorded name or the coach's pairing note", async () => {
    as(role);
    const response = await read();
    // Still answered, with the pairing in it: an error answer is not the fix.
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain('m-1');
    expect(text).not.toContain('ath-other');
    expect(text).not.toContain('coach-only pairing note');
    expect(text).not.toContain('Other Child');
  });
});
