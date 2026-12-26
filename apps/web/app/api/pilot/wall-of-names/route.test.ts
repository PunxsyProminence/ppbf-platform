import { NextRequest } from 'next/server';

import { visibleDoors } from '@/components/buildingMap';
import type { PilotRole } from '@/src/server/pilot/contracts';
import { requirePrincipal } from '@/src/server/pilot/http';
import { loadWallOfNames } from '@/src/server/pilot/wallOfNamesDb';

import { GET } from './route';

// Only who is asking and the database read are replaced. requireRole and
// jsonError are the real ones, so the status is the one a caller would get.
jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requirePrincipal: jest.fn(),
}));

jest.mock('@/src/server/pilot/wallOfNamesDb', () => ({
  loadWallOfNames: jest.fn(),
}));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockLoad = loadWallOfNames as jest.Mock;

const BOARD = { total_people: 1, years: [] };

function get(query = '') {
  return GET(new NextRequest(`https://example.test/api/pilot/wall-of-names${query}`));
}

function signedInAs(role: PilotRole) {
  mockRequirePrincipal.mockResolvedValue({
    accountId: `acct-${role}`,
    organizationId: 'org-a',
    role,
    authProvider: 'microsoft',
    signInMethod: 'microsoft',
  });
}

beforeEach(() => {
  jest.resetAllMocks();
  mockLoad.mockResolvedValue(BOARD);
});

describe('GET /api/pilot/wall-of-names is for members only (audit F-12, "A: Members only")', () => {
  // 'admin' is the legacy row name for organization_admin (roleAlias.ts).
  test.each<PilotRole>(['athlete', 'parent', 'coach', 'organization_admin', 'admin'])(
    '%s reads the wall of their own gym',
    async (role) => {
      signedInAs(role);

      const response = await get('?organization_id=org-b');

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true, board: BOARD });
      expect(mockLoad).toHaveBeenCalledTimes(1);
      expect(mockLoad).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org-a' }));
    },
  );

  test.each<PilotRole>(['board', 'platform_owner', 'volunteer', 'staff'])(
    '%s is refused before any child is read',
    async (role) => {
      signedInAs(role);

      const response = await get();

      expect(response.status).toBe(403);
      expect(await response.json()).not.toHaveProperty('board');
      expect(mockLoad).not.toHaveBeenCalled();
    },
  );

  test('nobody signed in gets 401 and nothing is read', async () => {
    mockRequirePrincipal.mockRejectedValue(new Error('Unauthorized'));

    expect((await get()).status).toBe(401);
    expect(mockLoad).not.toHaveBeenCalled();
  });
});

describe('the door to /names is shown to the roles the route admits', () => {
  const sees = (role: Parameters<typeof visibleDoors>[0]) =>
    visibleDoors(role).some((door) => door.href === '/names');

  test.each(['athlete', 'parent', 'coach', 'admin'] as const)('%s sees it', (role) => {
    expect(sees(role)).toBe(true);
  });

  test.each(['board', 'platform_owner', 'volunteer', 'staff'] as const)('%s does not', (role) => {
    expect(sees(role)).toBe(false);
  });
});
