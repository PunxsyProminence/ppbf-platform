import { NextResponse, type NextRequest } from 'next/server';

import { calendarDayKey } from '@/lib/calendarDay';
import { assertActorCanAccessAthlete, assertAthleteUpdateAllowed, requireRole } from '@/src/server/pilot/access';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import type { PilotAthlete } from '@/src/server/pilot/contracts';
import { withTransaction } from '@/src/server/pilot/db';
import { getAthleteForUpdate, upsertAthlete } from '@/src/server/pilot/entities';
import { ConflictError } from '@/src/server/pilot/errors';
import { assertCoachOfGym } from '@/src/server/pilot/gymReferences';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { ATHLETE_OPENED_FIELDS, validateAthleteUpdatePayload } from '@/src/server/pilot/validation';

export const runtime = 'nodejs';

// The fields a correction can move. athlete_id keys the record, and the two
// timestamps are bookkeeping, so neither belongs in a list of what a person
// changed about a child.
const CORRECTABLE_FIELDS = [
  'full_name',
  'dob',
  'weight_class',
  'gym_status',
  'emergency_contact',
  'coach_id',
] as const;

/**
 * pilot.athletes.dob is a `date` column, which can come back as a Date at
 * local midnight while the request carries a YYYY-MM-DD string, so a date of
 * birth would be reported as changed on every save. calendarDayKey is the same
 * normalizer assertAthleteUpdateAllowed uses to refuse an athlete moving their
 * own dob; one function means the audit and the refusal agree on what changed.
 * It trims strings and stringifies everything else, which is what every other
 * correctable field needs too.
 */
const comparable = calendarDayKey;

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['organization_admin', 'coach', 'athlete']);

    const { athlete: payload, opened } = validateAthleteUpdatePayload(await request.json(), new Date().toISOString());
    await assertActorCanAccessAthlete(principal, payload.athlete_id);

    // The check, the write and the audit row in one transaction, under a lock
    // on the row: a tab opened earlier cannot put back an old emergency
    // contact, coach or weight class over a save made since. The values are
    // compared, not updated_at, which older pages wrote from the browser's
    // clock; it is the server's clock now.
    await withTransaction(async (client) => {
      const current = await getAthleteForUpdate(client, principal.organizationId, payload.athlete_id);
      if (!current) {
        throw new Error('Missing athlete record');
      }

      // A change this person may not make is refused as that, stale form or
      // not. It is judged against what they opened, so a field someone else
      // changed since (a new coach, a new gym status) is the 409 below, not a
      // 403 for a change this person never made.
      assertAthleteUpdateAllowed(principal, opened, payload);

      const movedFields = ATHLETE_OPENED_FIELDS.filter((field) => (
        field === 'active_flag'
          ? Boolean(current.active_flag) !== opened.active_flag
          : comparable((current as PilotAthlete)[field]) !== comparable(opened[field])
      ));
      if (movedFields.length > 0) {
        // No values in the answer: the page reads the record again and names
        // what moved itself.
        throw new ConflictError(
          'Someone changed this record since you opened it. Nothing was saved.',
          'ATHLETE_RECORD_CHANGED',
        );
      }

      // The record is as opened now; the guard holds against it as before.
      assertAthleteUpdateAllowed(principal, current, payload);
      // Only a change of coach is asked about: a record whose coach has left can still be corrected.
      if (payload.coach_id !== current.coach_id) await assertCoachOfGym(principal.organizationId, payload.coach_id, 'coach_id', client);
      await upsertAthlete(principal.organizationId, payload, client);

      // Field names only, never their values: audit details are mirrored into
      // SHADOW's event stream, so a correction to a minor's name, date of birth
      // or emergency contact must not copy it there. Offboarding is called out
      // separately because "who took this child off the roster, and when" is a
      // question the record has to be able to answer on its own.
      const changedFields = CORRECTABLE_FIELDS.filter(
        (field) => comparable((current as PilotAthlete)[field]) !== comparable(payload[field]),
      );

      await writePilotAuditEvent({
        event_type: 'update',
        actor_account_id: principal.accountId,
        actor_role: principal.role,
        organization_id: principal.organizationId,
        entity_type: 'athlete',
        entity_id: payload.athlete_id,
        details: {
          changed_fields: changedFields,
          ...(current.active_flag !== payload.active_flag
            ? { active_flag_change: payload.active_flag ? 'reactivated' : 'deactivated' }
            : {}),
        },
      }, client);
    });

    return NextResponse.json({ ok: true, athlete_id: payload.athlete_id });
  } catch (error) {
    return jsonError(error);
  }
}
