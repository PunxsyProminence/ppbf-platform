import type { SignInMethod } from './auth';
import type { PilotRole } from './contracts';
import { requiredCredentialFor } from './credentialPolicy';
import { gymOpensTo } from './gymSwitch';

const ROLES: PilotRole[] = ['platform_owner', 'organization_admin', 'admin', 'board', 'coach', 'staff', 'volunteer', 'parent', 'athlete'];
const METHODS: Array<SignInMethod | null> = ['microsoft', 'magic_link', 'password', 'pin', 'labelling_pin', null];
const opens = (home: PilotRole, method: SignInMethod | null, role: PilotRole, owner = home === 'platform_owner', provider: 'microsoft' | 'ppbf_local' = 'microsoft') =>
  gymOpensTo({ home_role: home, is_platform_owner: owner, auth_provider: provider }, method, role).opens;

test('every pairing that opens is one the role held there would have been signed in to', () => {
  const opened = ROLES.flatMap((home) => METHODS.flatMap((method) => ROLES.filter((role) => opens(home, method, role)).map((role) => ({ home, method, role }))));
  expect(opened.length).toBeGreaterThan(0);
  for (const { home, method, role } of opened) {
    // A Microsoft role only on a Microsoft session, whatever the home role asks for.
    if (requiredCredentialFor({ role }) === 'microsoft') expect(method).toBe('microsoft');
    else expect(['microsoft', 'magic_link', ...(role === 'parent' ? ['password'] : [])]).toContain(method);
    expect([home, role]).not.toContain('athlete');
    if (role === 'platform_owner') expect(home).toBe('platform_owner');
  }
});

test('the ordinary moves are open', () => {
  expect(opens('coach', 'magic_link', 'parent')).toBe(true);
  expect(opens('parent', 'password', 'parent')).toBe(true);
  expect(opens('organization_admin', 'microsoft', 'coach')).toBe(true);
  expect(opens('parent', 'microsoft', 'coach')).toBe(true);
  // Someone who coaches at home may run another gym, on a Microsoft sign-in and no other.
  expect(METHODS.filter((method) => opens('coach', method, 'organization_admin'))).toEqual(['microsoft']);
  expect(METHODS.filter((method) => opens('coach', method, 'board'))).toEqual(['microsoft']);
});

test('an athlete\'s login, and an athlete\'s place, get the neutral answer: no sign-in is named that would help', () => {
  for (const [home, role] of [['athlete', 'coach'], ['athlete', 'parent'], ['coach', 'athlete']] as const) {
    expect(gymOpensTo({ home_role: home, is_platform_owner: false, auth_provider: 'microsoft' }, 'microsoft', role)).toEqual({ opens: false, needs: null });
  }
});

test('a local login opens nothing, nor does an owner\'s role without the owner\'s home role or flag', () => {
  for (const role of ROLES) expect(opens('coach', 'magic_link', role, false, 'ppbf_local')).toBe(false);
  expect(opens('organization_admin', 'microsoft', 'platform_owner', true)).toBe(false);
  expect(opens('platform_owner', 'microsoft', 'platform_owner', false)).toBe(false);
});
