// API authorization audit, 2026-12-24 (docs/current/API_AUTHZ_AUDIT_2026-12-24.md).
//
// F-01 (CRITICAL). The athlete path of `action: 'nominate'` is not gated on
// the nominee (the owner's peer-nomination design, see the route's header),
// and the answer hands the nominating athlete the nominee's row: full name,
// status and the rest of NOMINATION_FIELDS. Only nominated_by_account_id is
// removed. An athlete who sends another athlete's id reads that athlete's
// name.
//
// The case is `test.failing` (jest's spelling of an expected failure): it
// asserts the fixed behaviour, fails today, and so passes CI. When the route
// stops sending another athlete's fields back, jest reports this case as
// failed with "Failing test passed": delete `.failing` then. No product code
// is changed by the audit.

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
  expect((await response.json()).item.nomination_id).toBe('nom-1');
});

test.failing("F-01: an athlete who nominates a peer does not get the peer's name or record fields back", async () => {
  const response = await nominate('ath-peer');
  const text = await response.text();
  // Whatever the fixed answer looks like (a bare receipt, or a refusal), it
  // must not carry another athlete's name.
  expect(text).not.toContain('Peer Athlete');
  expect(text).not.toContain('athlete_name');
});
