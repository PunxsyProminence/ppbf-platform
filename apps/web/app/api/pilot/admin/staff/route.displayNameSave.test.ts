/** @jest-environment node */
// Saving a staff name: a sign-in is refused before anything is written (OD-2026-10-06-025).
import { NextRequest } from 'next/server';

import { PATCH } from './route';
import { queryOne } from '@/src/server/pilot/db';

// The real writer (profileDb.setStaffDisplayName) over a mocked database.
jest.mock('@/src/server/pilot/db', () => ({
  ...jest.requireActual('@/src/server/pilot/db'),
  queryOne: jest.fn(async () => ({ account_id: 'Coach-Login-7' })),
}));
jest.mock('@/src/server/pilot/audit', () => ({ writePilotAuditEvent: jest.fn(async () => undefined) }));
jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requireMicrosoftAuthenticatedPrincipal: jest.fn(async () => ({
    accountId: 'admin-1', role: 'organization_admin', organizationId: 'org-1',
  })),
}));

const save = (displayName: string) => PATCH(new NextRequest('https://ppbf.example/api/pilot/admin/staff', {
  method: 'PATCH',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ account_id: 'Coach-Login-7', display_name: displayName }),
} as never));

afterEach(() => {
  jest.clearAllMocks();
});

test.each([
  ['dana@example.test', 'A display name cannot contain "@". Type the person\'s name, not their sign-in.'],
  ['Dana @ the gym', 'A display name cannot contain "@". Type the person\'s name, not their sign-in.'],
  ['dana\uFF20example.test', 'A display name cannot contain "@". Type the person\'s name, not their sign-in.'],
  ['\uFF43oach-login-7', 'A display name cannot be the account ID. Type the person\'s name.'],
  ['coach-login-7', 'A display name cannot be the account ID. Type the person\'s name.'],
  ['  Coach   COACH-LOGIN-7 ', 'A display name cannot be the account ID. Type the person\'s name.'],
])('refuses %j with a plain message and writes nothing', async (displayName, message) => {
  const response = await save(displayName);

  expect(response.status).toBe(400);
  expect((await response.json()).error).toBe(message);
  expect(queryOne).not.toHaveBeenCalled();
});

test('a full-width name that is not a sign-in is stored as typed', async () => {
  expect((await save('\uFF24ana Fox')).status).toBe(200);
  expect(jest.mocked(queryOne).mock.calls[0][1]?.[2]).toBe('\uFF24ana Fox');
});

test('an ordinary name still saves', async () => {
  const response = await save('Dana Fox');

  expect(response.status).toBe(200);
  expect(jest.mocked(queryOne).mock.calls[0][1]?.slice(0, 3)).toEqual(['org-1', 'Coach-Login-7', 'Dana Fox']);
});
