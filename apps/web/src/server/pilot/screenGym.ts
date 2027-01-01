/**
 * THE GYM A SCREEN NAMES (GYM2_PLAN step 1d).
 *
 * Nobody signed in: the operating gym, as the public pages always have
 * (OD-2026-09-28-007). Signed in: the gym the SESSION is in. A gym with no
 * profile of its own shows its organization name and nothing else. When the
 * session or the name cannot be read, no gym is named: never another gym's.
 *
 * NOTHING HERE IS KEPT BETWEEN REQUESTS. `cache` is React's, one request long;
 * it only lets the page title and the layout share one session read. The
 * stored profile is held for 60 seconds by gym id (organizationProfileStore.ts).
 */
import { cache } from 'react';
import { headers } from 'next/headers';
import { NextRequest } from 'next/server';

import type { OrganizationProfile } from '@/src/shared/organizationProfile';
import { resolvePrincipal } from './auth';
import { queryOne } from './db';
import { PILOT_SESSION_COOKIE } from './env';
import {
  getOperatingOrganizationProfileOrNull,
  getOrganizationProfile,
  OrganizationProfileUnavailableError,
  READ_TIMEOUT_MS,
  withTimeout,
} from './organizationProfileStore';

export interface ScreenGym {
  /** Whether `profile` was chosen by a session, and not for a signed-out visitor. */
  signedIn: boolean;
  profile: OrganizationProfile | null;
}

/** A gym known by name only. Every other fact is blank, and each reader leaves a blank one out. */
function nameOnly(name: string): OrganizationProfile {
  return {
    brand: name, legalName: name, shortName: name, commonName: name,
    ein: '', url: '', domain: '', email: '', donationsEmail: '', grantsEmail: '',
    established: '', town: '', serviceArea: '', serviceAreaShort: '',
    physical: { street: '', city: '', region: '', postalCode: '' },
    mailing: '', headCoachName: '',
  };
}

/** One gym's own profile, or its organization name alone. Never the development profile, never another gym's. */
export async function getGymProfileOrName(organizationId: string): Promise<OrganizationProfile | null> {
  try {
    return await getOrganizationProfile(organizationId, { production: true });
  } catch (error) {
    if (!(error instanceof OrganizationProfileUnavailableError)) throw error;
  }
  const row = await queryOne<{ organization_name: string }>(
    'select organization_name from pilot.organizations where organization_id = $1',
    [organizationId],
  );
  const name = row?.organization_name?.trim();
  return name ? nameOnly(name) : null;
}

async function sessionGym(request: NextRequest): Promise<ScreenGym | null> {
  const principal = await resolvePrincipal(request);
  return principal && { signedIn: true, profile: await getGymProfileOrName(principal.organizationId) };
}

async function readScreenGym(): Promise<ScreenGym> {
  const request = new NextRequest('http://pilot.internal/screen-gym', { headers: new Headers(await headers()) });
  // No database configured (the e2e dev server, a fresh checkout) means no sessions either.
  if (request.cookies.get(PILOT_SESSION_COOKIE)?.value && process.env.AZURE_POSTGRES_CONNECTION_STRING?.trim()) {
    try {
      const gym = await withTimeout(sessionGym(request), READ_TIMEOUT_MS * 2);
      if (gym) return gym;
    } catch (error) {
      // Every page sits under the layout, sign-in included: it goes on, unnamed.
      console.error('screen-gym-unavailable', { name: error instanceof Error ? error.name : typeof error });
      return { signedIn: false, profile: null };
    }
  }
  return { signedIn: false, profile: await getOperatingOrganizationProfileOrNull() };
}

export const getScreenGym = cache(readScreenGym);
