import { NextResponse, type NextRequest } from 'next/server';

import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { getGymProfileOrName } from '@/src/server/pilot/screenGym';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The gym this session is in, as its screens name it (screenGym.ts): what the
 * layout would have rendered had the page been loaded signed in. For a browser
 * that signed in without loading a page (ScreenGymProvider.tsx). It takes
 * nothing: the gym is the session's own.
 */
export async function GET(request: NextRequest) {
  let response: NextResponse;
  try {
    const principal = await requirePrincipal(request);
    response = NextResponse.json({ profile: await getGymProfileOrName(principal.organizationId) });
  } catch (error) {
    response = jsonError(error);
  }
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}
