/** @jest-environment node */
// Saving a staff name: a sign-in is refused before anything is written (OD-2026-10-06-025).
import { NextRequest } from 'next/server';

import { PATCH } from './route';
import { setStaffDisplayName } from '@/src/server/pilot/profileDb';

jest.mock('@/src/server/pilot/profileDb', () => ({ setStaffDisplayName: jest.fn(async () => true) }));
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
  ['coach-login-7', 'A display name cannot be the account ID. Type the person\'s name.'],
  ['  Coach   COACH-LOGIN-7 ', 'A display name cannot be the account ID. Type the person\'s name.'],
])('refuses %j with a plain message and writes nothing', async (displayName, message) => {
  const response = await save(displayName);

  expect(response.status).toBe(400);
  expect((await response.json()).error).toBe(message);
  expect(setStaffDisplayName).not.toHaveBeenCalled();
});

test('an ordinary name still saves', async () => {
  const response = await save('Dana Fox');

  expect(response.status).toBe(200);
  expect(jest.mocked(setStaffDisplayName).mock.calls[0].slice(0, 3)).toEqual(['org-1', 'Coach-Login-7', 'Dana Fox']);
});
