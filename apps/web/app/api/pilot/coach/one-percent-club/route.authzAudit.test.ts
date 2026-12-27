// API authorization audit, 2026-12-24 (docs/current/API_AUTHZ_AUDIT_2026-12-24.md).
//
// F-01 (CRITICAL). The athlete path of `action: 'nominate'` is not gated on
// the nominee (the owner's peer-nomination design, see the route's header),
// and the answer hands the nominating athlete the nominee's row: full name,
// status and the rest of NOMINATION_FIELDS. Only nominated_by_account_id is
// removed. An athlete who sends another athlete's id reads that athlete's
// name.
//
// Fixed on main by PR #3011 (App Overwatch ruling, option A) while the audit
// pull request was open. The two cases below were written as `test.failing`
// (jest's expected failure) and began to pass when the fix merged; `.failing`
// was removed then, and they are now ordinary tests that pin the fix. No
// product code is changed by the audit.

import { NextRequest } from 'next/server';

import { POST } from './route';
import { requirePrincipal } from '@/src/server/pilot/http';
import { createNomination } from '@/src/server/pilot/onePercentClub';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/access', () => {
  const actual = jest.requireActual('@/src/server/pilot/access');
  return { ...actual, assertActorCanAccessAthlete: jest.fn(), assertAthleteBelongsToOrganization: jest.fn() };
});

jest.mock('@/src/server/pilot/audit', () => ({ writePilotAuditEvent: jest.fn() }));

jest.mock('@/src/server/pilot/onePercentClub', () => {
  const actual = jest.requireActual('@/src/server/pilot/onePercentClub');
  return { ...actual, createNomination: jest.fn() };
});

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockCreate = createNomination as jest.Mock;

// The row createNomination returns (NOMINATION_FIELDS, onePercentClub.ts): it
// carries the NOMINEE's name. Made-up values only.
const PEER_ROW = {
  organization_id: 'org-a',
  nomination_id: 'nom-1',
  athlete_id: 'ath-peer',
  athlete_name: 'Peer Athlete',
  source: 'self_peer_nomination',
  nominated_by_account_id: 'acct-athlete-1',
  nominated_by_role: 'athlete',
  nominated_by_display_name: 'An athlete',
  nominator_note: '',
  milestone_key: null,
  status: 'open',
  withdrawal_reason: null,
  expires_at: '2027-01-07T00:00:00.000Z',
  decided_at: null,
  created_at: '2026-12-24T00:00:00.000Z',
};

function asAthlete(): void {
  mockRequirePrincipal.mockResolvedValue({
    accountId: 'acct-athlete-1',
    role: 'athlete',
    organizationId: 'org-a',
    athleteId: 'ath-self',
    sessionToken: 'token',
    authProvider: 'ppbf_local',
  } as PilotPrincipal);
}

function nominate(athleteId: string): Promise<Response> {
  return POST(new NextRequest('http://localhost/api/pilot/coach/one-percent-club', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'nominate', athlete_id: athleteId }),
  }));
}

beforeEach(() => {
  jest.clearAllMocks();
  mockCreate.mockResolvedValue({ ...PEER_ROW });
  asAthlete();
});

// Positive control: the request below is the one the failing case sends, and
// today it is answered 200 with the nomination created for the peer. Without
// this, the failing case could be failing for an unrelated reason (a 500, a
// refused role) and still read as "the hole is open".
test('control: an athlete nominating a peer is answered 200 and the nomination is created for the peer', async () => {
  const response = await nominate('ath-peer');
  expect(response.status).toBe(200);
  expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({
    athleteId: 'ath-peer', nominatorRole: 'athlete', nominatorAthleteId: 'ath-self',
  }));
});

test("F-01: an athlete who nominates a peer does not get the peer's name or record fields back", async () => {
  const response = await nominate('ath-peer');
  // Whatever the fixed answer looks like (a bare receipt, or a refusal), it
  // must not carry another athlete's name. A 500 is not a fix.
  expect(response.status).toBeLessThan(500);
  const text = await response.text();
  expect(text).not.toContain('Peer Athlete');
  expect(text).not.toContain('athlete_name');
});

// The route also passes `milestone_key` through for an athlete (route.ts:107),
// and the row's `source` comes back as 'milestone_surfaced' only when the
// NOMINEE has really earned that milestone (onePercentClub.ts:303-308). So the
// answer tells an athlete whether a peer earned it.
test("F-01: an athlete who names a milestone for a peer is not told whether the peer earned it", async () => {
  mockCreate.mockResolvedValue({ ...PEER_ROW, source: 'milestone_surfaced', milestone_key: 'first_session' });
  const response = await POST(new NextRequest('http://localhost/api/pilot/coach/one-percent-club', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'nominate', athlete_id: 'ath-peer', milestone_key: 'first_session' }),
  }));
  expect(response.status).toBeLessThan(500);
  const text = await response.text();
  expect(text).not.toContain('milestone_surfaced');
  expect(text).not.toContain('first_session');
});

// Not covered here: the three refusal sentences (already a member, already
// open, closed recently). They are thrown inside createNomination, which this
// file replaces; the audit lists them under F-01.
