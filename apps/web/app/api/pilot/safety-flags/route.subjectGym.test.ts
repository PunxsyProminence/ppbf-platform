/*
  Audit F-06 (#2997): an organization admin naming an account outside their gym
  as a flag's subject. The route and the service run for real; only the session
  and the database rows are faked, so the bodies compared are the ones sent.
  The SQL itself is proved in safetyFlags.pg.test.ts.
*/
import { NextRequest } from 'next/server';

jest.mock('@/src/server/pilot/db', () => ({ query: jest.fn(), queryOne: jest.fn(), withTransaction: jest.fn() }));
jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requirePrincipal: jest.fn(),
}));
jest.mock('@/src/server/pilot/audit', () => ({ writePilotAuditEvent: jest.fn().mockResolvedValue(undefined) }));

import { POST } from './route';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { queryOne } from '@/src/server/pilot/db';
import { requirePrincipal } from '@/src/server/pilot/http';

const mockQueryOne = queryOne as jest.Mock;
let warn: jest.SpyInstance;

/** The subject read answers `subject`; the insert answers a written row. */
function rows(subject: { of_organization: boolean } | null) {
  mockQueryOne.mockImplementation(async (sql: string) => (
    sql.includes('insert into pilot.safety_flags')
      ? { flag_id: 'flag-1', flag_class: 'system_guidance', flag_code: 'certification_lapsed', severity: 'advisory' }
      : subject
  ));
}
const inserts = () => mockQueryOne.mock.calls.filter(([sql]) => String(sql).includes('insert into pilot.safety_flags'));

async function send(body: Record<string, unknown>) {
  const response = await POST(new NextRequest('http://localhost/api/pilot/safety-flags', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ flag_class: 'system_guidance', flag_code: 'certification_lapsed', ...body }),
  }));
  return { status: response.status, body: await response.json() };
}

beforeEach(() => {
  jest.clearAllMocks();
  (requirePrincipal as jest.Mock).mockResolvedValue({
    accountId: 'acct-admin-a', role: 'organization_admin', organizationId: 'org-a', athleteId: null,
  });
  warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => warn.mockRestore());

test("another gym's account and an id nobody holds get the identical 404, and nothing is written", async () => {
  rows({ of_organization: false });
  const otherGym = await send({ person_account_id: 'acct-parent-b' });
  const readsForOtherGym = mockQueryOne.mock.calls.length;
  rows(null);
  const nobody = await send({ person_account_id: 'acct-nobody' });

  expect(otherGym).toEqual({
    status: 404, body: { error: 'No account with that ID in this gym.', code: 'SAFETY_FLAG_PERSON_NOT_FOUND' },
  });
  expect(nobody).toEqual(otherGym);
  // The same one read each, so the work done does not tell them apart either.
  expect(readsForOtherGym).toBe(1);
  expect(mockQueryOne).toHaveBeenCalledTimes(2);
  expect(writePilotAuditEvent).not.toHaveBeenCalled();
  // The reason is in the server log only, and names no account.
  expect(warn.mock.calls).toEqual([
    ['safety-flag-subject-refused', { reason: 'other_organization' }],
    ['safety-flag-subject-refused', { reason: 'unknown_account' }],
  ]);
});

test('naming an athlete of this gym as well does not carry the account past the check', async () => {
  rows({ of_organization: false });
  expect((await send({ athlete_id: 'ath-1', person_account_id: 'acct-parent-b' })).status).toBe(404);
  expect(inserts()).toHaveLength(0);
});

test('an account of this gym is flagged as before, checked against the session gym and the trimmed id', async () => {
  rows({ of_organization: true });
  expect((await send({ person_account_id: '  acct-coach-a ', organization_id: 'org-b' })).status).toBe(201);
  expect(mockQueryOne.mock.calls[0][1]).toEqual(['acct-coach-a', 'org-a']);
  expect(inserts()).toHaveLength(1);
});

test('an athlete-only flag asks nothing about accounts', async () => {
  rows(null);
  expect((await send({ athlete_id: 'ath-1' })).status).toBe(201);
  expect(mockQueryOne).toHaveBeenCalledTimes(1);
});

test('a failed read refuses: the flag is not written', async () => {
  mockQueryOne.mockRejectedValue(new Error('connection lost'));
  const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  expect(await send({ person_account_id: 'acct-coach-a' })).toEqual({ status: 500, body: { error: 'Internal server error' } });
  expect(inserts()).toHaveLength(0);
  error.mockRestore();
});
