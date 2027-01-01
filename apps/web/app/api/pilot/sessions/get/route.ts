import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { getSessionById } from '@/src/server/pilot/entities';
import {
  athleteIsAdultOnFile,
  isFamilyRecordCaller,
  toAdultOwnSession,
  toFamilySession,
} from '@/src/server/pilot/familyRecordView';
import { jsonError, nullIfAccessRefused, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['organization_admin', 'coach', 'athlete']);

    const body = (await request.json()) as { session_id?: string };
    const sessionId = body.session_id?.trim() || '';
    if (!sessionId) {
      throw new Error('Missing session_id');
    }

    const sessionRecord = await getSessionById(principal.organizationId, sessionId);
    if (!sessionRecord) {
      return NextResponse.json({ found: false });
    }

    // Someone else's id answers exactly as an id that does not exist (F-10).
    const allowed = await nullIfAccessRefused('sessions/get', () => assertActorCanAccessAthlete(principal, sessionRecord.athlete_id));
    if (allowed === null) {
      return NextResponse.json({ found: false });
    }

    // The athlete gets named fields (#1558 item three); staff keep the row.
    // D18 (lane ADULTVIEW-1; an AI decision under Jason's 2026-12-11 words):
    // an athlete reading their OWN session who is 18 or over by the stored
    // date of birth also reads back the session type and enjoyment they typed
    // at check-out. Everyone else in the family branch gets today's answer,
    // with no new key. The date of birth is read only for this caller.
    const ownAdult =
      principal.role === 'athlete'
      && principal.athleteId === sessionRecord.athlete_id
      && (await athleteIsAdultOnFile(principal.organizationId, sessionRecord.athlete_id));
    return NextResponse.json({
      found: true,
      session: ownAdult
        ? toAdultOwnSession(sessionRecord)
        : isFamilyRecordCaller(principal.role) ? toFamilySession(sessionRecord) : sessionRecord,
    });
  } catch (error) {
    return jsonError(error);
  }
}
