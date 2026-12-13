import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { getSessionById, upsertSession } from '@/src/server/pilot/entities';
import { sessionMedicalRestrictionNote } from '@/src/server/pilot/medicalRestrictions';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { isSessionNoteWriter } from '@/src/server/pilot/sessionNotes';
import { assertDurationWrittenByAthlete, validateSessionPayload } from '@/src/server/pilot/validation';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['organization_admin', 'coach', 'athlete']);

    // notesOptional: a body without `notes` leaves the stored note as it is
    // (ENDTRAIN-1, 31A-F3) -- check-out sends none.
    const payload = validateSessionPayload(await request.json(), { notesOptional: true });
    // Minutes are the athlete's own report; staff writes may not carry them.
    assertDurationWrittenByAthlete(principal.role, payload);
    const current = await getSessionById(principal.organizationId, payload.session_id);
    if (!current) {
      throw new Error('Missing session record');
    }

    await assertActorCanAccessAthlete(principal, current.athlete_id);
    await assertActorCanAccessAthlete(principal, payload.athlete_id);

    // USA Boxing medical restriction (P22b, Q8). Read before the write so a
    // failed read writes nothing; upsertSession refuses a 'sparring' tag itself.
    const restrictionNote = await sessionMedicalRestrictionNote({
      organizationId: principal.organizationId,
      athleteId: payload.athlete_id,
      date: payload.date,
    });

    // Compare-and-set: the write carries the owner just authorized, so a
    // concurrent owner change between the lookup above and this write fails
    // closed instead of overwriting a row that moved. noteWriter says whether
    // the caller may change the note's text (OD-2026-10-06-025 ruling 4:
    // only the writer); the store refuses the change for anyone else.
    //
    // The session write and its audit row commit together or not at all
    // (SESSNOTE-1, 28C-F8): an audit failure used to answer "failed" for a
    // note the coach could already read. Now a failure here means nothing
    // was stored. No route passes reopen (Overwatch ruling A on #2656), so a
    // write to a closed session keeps it closed.
    await upsertSession(
      principal.organizationId,
      payload,
      {
        mode: 'update',
        expectedAthleteId: current.athlete_id,
        noteWriter: isSessionNoteWriter(principal, current.athlete_id),
      },
      {
        // Check-out lands here with completed_flag true. The close record's
        // method is the signed-in role -- the athlete's own check-out, or a
        // coach/admin completing it for them -- never anything in the body.
        closedBy: principal.role === 'athlete' ? 'athlete' : 'staff',
        // In the write's own transaction: the audit row (and its SHADOW
        // mirrors) commit with the session or not at all.
        afterWrite: (client) => writePilotAuditEvent({
          event_type: 'update',
          actor_account_id: principal.accountId,
          actor_role: principal.role,
          organization_id: principal.organizationId,
          entity_type: 'session',
          entity_id: payload.session_id,
          details: { athlete_id: payload.athlete_id },
        }, client),
      },
    );

    return NextResponse.json({
      ok: true,
      session_id: payload.session_id,
      ...(restrictionNote ? { medical_restriction_note: restrictionNote } : {}),
    });
  } catch (error) {
    return jsonError(error);
  }
}
