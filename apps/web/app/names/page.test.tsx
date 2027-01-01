/**
 * @jest-environment jsdom
 */

// The page admits the roles GET /api/pilot/wall-of-names admits (audit F-12,
// the owner's "A: Members only"). A role the page let in and the route refused
// would read "The wall did not load", which is not what happened.

import type { ReactNode } from 'react';
import { render } from '@testing-library/react';

import WallOfNamesPage from './page';

let allowed: readonly string[] | null = null;

jest.mock('@/src/server/pilot/organizationProfileStore', () => ({
  getOperatingOrganizationProfileOrNull: jest.fn(),
}));

jest.mock('@/components/WallOfNames', () => ({ __esModule: true, default: () => null }));

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ allowedRoles, children }: { readonly allowedRoles: string[]; readonly children: ReactNode }) => {
    allowed = allowedRoles;
    return children;
  },
}));

test('the page admits members only', () => {
  render(<WallOfNamesPage />);
  expect([...(allowed ?? [])].sort()).toEqual(['admin', 'athlete', 'coach', 'parent']);
});
