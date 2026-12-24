// F-01 (CRITICAL), API authorization audit 2026-12-24
// (docs/current/API_AUTHZ_AUDIT_2026-12-24.md, PR #2997). App Overwatch
// answered option A: an athlete may still nominate themselves or a peer (the
// owner's design, route.ts header), but the answer is a receipt only, and the
// three refusals about the nominee's standing (already a member, an open
// nomination, closed recently) reach an athlete as one line with one status.
// Coach and organization-admin answers are unchanged.
//
// The first three cases are the audit file's control and its two
// `test.failing` F-01 cases, ported as ordinary tests. The refusal cases run
// the REAL createNomination over a mocked database, so they exercise the three
// throw sites in onePercentClub.ts, not a stand-in. Every id and name here is
// made up.

import { NextRequest } from 'next/server';

import { POST } from './route';
import { query, queryOne } from '@/src/server/pilot/db';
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

jest.mock('@/src/server/pilot/db', () => ({ query: jest.fn(), queryOne: jest.fn() }));

jest.mock('@/src/server/pilot/achievements', () => ({
  getCoachDisplayName: jest.fn().mockResolvedValue('Coach Example'),
  listMilestoneAwards: jest.fn().mockResolvedValue([]),
  countCompletedSessions: jest.fn().mockResolvedValue(0),
}));

jest.mock('@/src/server/pilot/onePercentClub', () => {
  const actual = jest.requireActual('@/src/server/pilot/onePercentClub');
  return { ...actual, createNomination: jest.fn() };
});

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockCreate = createNomination as jest.Mock;
const mockQuery = query as jest.Mock;
const mockQueryOne = queryOne as jest.Mock;
const realCreateNomination = jest.requireActual('@/src/server/pilot/onePercentClub')
  .createNomination as typeof createNomination;

// The row createNomination returns (NOMINATION_FIELDS, onePercentClub.ts): it
// carries the NOMINEE's name.
const PEER_ROW = {
  organization_id: 'org-a',
  nomination_id: 'nom-1',
  athlete_id: 'ath-peer',
  athlete_name: 'Peer Athlete',
  source: 'self_peer_nomination',
  nominated_by_account_id: 'acct-athlete-1',
  nominated_by_role: 'athlete',
  nominated_by_display_name: 'Self Athlete',
  nominator_note: 'works hard',
  milestone_key: null,
  status: 'open',
  withdrawal_reason: null,
  expires_at: '2027-01-23T00:00:00.000Z',
  decided_at: null,
  created_at: '2026-12-24T00:00:00.000Z',
};

const RECEIPT = { item: { nomination_id: 'nom-1', status: 'open' } };

function as(role: string, athleteId: string | null = null): void {
  mockRequirePrincipal.mockResolvedValue({
    accountId: `acct-${role}-1`,
    role,
    organizationId: 'org-a',
    athleteId,
    sessionToken: 'token',
    authProvider: 'ppbf_local',
  } as PilotPrincipal);
}
const asAthlete = () => as('athlete', 'ath-self');

function nominate(body: Record<string, unknown>): Promise<Response> {
  return POST(new NextRequest('http://localhost/api/pilot/coach/one-percent-club', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'nominate', ...body }),
  }));
}

beforeEach(() => {
  jest.clearAllMocks();
  mockCreate.mockResolvedValue({ ...PEER_ROW });
  mockQuery.mockReset();
  mockQueryOne.mockReset();
  asAthlete();
});

// ---- Ported from route.authzAudit.test.ts on PR #2997 ----------------------

test('control: an athlete nominating a peer is answered 200 and the nomination is created for the peer', async () => {
  const response = await nominate({ athlete_id: 'ath-peer' });
  expect(response.status).toBe(200);
  expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({
    athleteId: 'ath-peer', nominatorRole: 'athlete', nominatorAthleteId: 'ath-self',
  }));
});

test("F-01: an athlete who nominates a peer does not get the peer's name or record fields back", async () => {
  const response = await nominate({ athlete_id: 'ath-peer' });
  expect(response.status).toBeLessThan(500);
  const text = await response.text();
  expect(text).not.toContain('Peer Athlete');
  expect(text).not.toContain('athlete_name');
  // The fixed answer is the receipt and nothing else.
  expect(response.status).toBe(200);
  expect(JSON.parse(text)).toEqual(RECEIPT);
});

test('F-01: an athlete who names a milestone for a peer is not told whether the peer earned it', async () => {
  mockCreate.mockResolvedValue({ ...PEER_ROW, source: 'milestone_surfaced', milestone_key: 'first_session' });
  const response = await nominate({ athlete_id: 'ath-peer', milestone_key: 'first_session' });
  expect(response.status).toBeLessThan(500);
  const text = await response.text();
  expect(text).not.toContain('milestone_surfaced');
  expect(text).not.toContain('first_session');
  expect(JSON.parse(text)).toEqual(RECEIPT);
});

// ---- The receipt ------------------------------------------------------------

test("an athlete's answer carries none of the row's other fields, the nominator's own included", async () => {
  const text = await (await nominate({ athlete_id: 'ath-peer', note: 'works hard' })).text();
  for (const value of ['Peer Athlete', 'ath-peer', 'Self Athlete', 'acct-athlete-1', 'works hard',
    'self_peer_nomination', 'org-a', '2027-01-23']) {
    expect(text).not.toContain(value);
  }
});

test('the role is read from the session, not the body: an athlete claiming a staff role still gets the receipt', async () => {
  const response = await nominate({
    athlete_id: 'ath-peer', role: 'coach', nominator_role: 'organization_admin', nominatorRole: 'coach',
  });
  expect(await response.json()).toEqual(RECEIPT);
  expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ nominatorRole: 'athlete' }));
});

test.each(['coach', 'organization_admin'])('control: the %s role still gets the whole row back', async (role) => {
  as(role);
  const response = await nominate({ athlete_id: 'ath-peer' });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ item: PEER_ROW });
});

// ---- The three refusals, through the real createNomination ------------------

const FIVE_DAYS_AGO = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString();

const STANDINGS: Array<[string, Array<{ status: string; decided_at: string | null }>, RegExp]> = [
  ['already a member', [{ status: 'confirmed', decided_at: '2026-01-01T00:00:00Z' }],
    /^This athlete is already a 1% Club member\.$/],
  ['an open nomination', [{ status: 'open', decided_at: null }],
    /^This athlete already has an open 1% Club nomination\.$/],
  ['closed recently', [{ status: 'withdrawn', decided_at: FIVE_DAYS_AGO }],
    /^This athlete's last nomination closed recently\. Re-nomination opens in \d+ days?\.$/],
];

/** Puts the nominee's history in the mocked database and lets the real createNomination run. */
function nomineeHistory(history: Array<{ status: string; decided_at: string | null }>): void {
  mockCreate.mockImplementation(realCreateNomination);
  mockQueryOne.mockImplementation((sql: string) => {
    if (sql.includes('select athlete_id from pilot.athletes')) return Promise.resolve({ athlete_id: 'ath-peer' });
    return Promise.reject(new Error(`Unhandled queryOne in test: ${sql}`));
  });
  mockQuery.mockImplementation((sql: string) => {
    if (sql.includes("set status = 'expired'")) return Promise.resolve([]);
    if (sql.includes('order by created_at desc')) return Promise.resolve(history);
    return Promise.reject(new Error(`Unhandled query in test: ${sql}`));
  });
}

async function refusal(body: Record<string, unknown>) {
  const response = await nominate(body);
  return { status: response.status, text: await response.text() };
}

test('an athlete gets one identical answer for all three refusals, naming none of them', async () => {
  const answers: Array<{ status: number; text: string }> = [];
  for (const [, history] of STANDINGS) {
    nomineeHistory(history);
    answers.push(await refusal({ athlete_id: 'ath-peer' }));
  }
  // The helper really refused each time (not a 404 or a 500 from the harness).
  expect(answers.map((answer) => answer.status)).toEqual([409, 409, 409]);
  expect(new Set(answers.map((answer) => answer.text)).size).toBe(1);
  expect(JSON.parse(answers[0].text)).toEqual({ error: "This nomination can't be filed right now." });
  for (const fragment of ['member', 'open', 'closed', 'Re-nomination', 'day', '1% Club', 'Peer Athlete']) {
    expect(answers[0].text).not.toContain(fragment);
  }
});

test('the same one answer when an athlete nominates themselves, and when the body claims a staff role', async () => {
  as('athlete', 'ath-peer');
  for (const [, history] of STANDINGS) {
    nomineeHistory(history);
    expect(await refusal({ athlete_id: 'ath-peer' }))
      .toEqual({ status: 409, text: JSON.stringify({ error: "This nomination can't be filed right now." }) });
  }
  asAthlete();
  nomineeHistory(STANDINGS[0][1]);
  expect(await refusal({ athlete_id: 'ath-peer', role: 'coach' }))
    .toEqual({ status: 409, text: JSON.stringify({ error: "This nomination can't be filed right now." }) });
});

test.each(['coach', 'organization_admin'])('control: the %s role still reads each refusal as it is today', async (role) => {
  as(role);
  for (const [, history, message] of STANDINGS) {
    nomineeHistory(history);
    const answer = await refusal({ athlete_id: 'ath-peer' });
    expect(answer.status).toBe(409);
    const body = JSON.parse(answer.text);
    expect(Object.keys(body)).toEqual(['error']);
    expect(body.error).toMatch(message);
  }
});
