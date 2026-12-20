import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, isOrganizationAdminRole, requireRole } from '@/src/server/pilot/access';
import { sparringIncidentNotes } from '@/src/server/pilot/appNotes';
import { gymToday } from '@/src/server/pilot/competenceCohorts';
import { ForbiddenError, NotFoundError, ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { parseDay } from '@/src/server/pilot/medicalRestrictions';
import { withoutIncidentAccountIds } from '@/src/server/pilot/withoutIncidentAccountIds';
import {
  BODY_AREAS,
  type BodyArea,
  INCIDENT_NOTE_MAX,
  INCIDENT_TYPES,
  INCIDENT_VOID_REASON_MAX,
  INVOLVED_VALUES,
  type IncidentType,
  type Involved,
  SPARRING_INCIDENT_WRITER_ROLES,
  type SparringIncidentRow,
  type SparringIncidentVoidRole,
  type SparringIncidentWriterRole,
  daysLostCountAgainst,
  daysLostCountForMember,
  getSparringIncidentById,
  getSparringIncidentForPartnerWrite,
  type SparringIncidentForWrite,
  listSparringIncidents,
  notesForIncident,
  readDaysLost,
  recordIncidentFollowUp,
  recordSparringIncident,
  recordUsabReport,
  sparringSegmentAthlete,
  voidSparringIncident,
} from '@/src/server/pilot/sparringIncidents';

export const runtime = 'nodejs';

// Sparring hard incidents, staff side (Backbone P20; lane BB-2, PR BB2-6).
//
// WHO. Coaches, organization admins and admins (plan PR #2309 "Permissions"),
// and for each request only on an athlete assertActorCanAccessAthlete admits
// -- the P22 and sparring-exposure pattern. Athletes and parents stop at the
// role gate. The organization is always the principal's own.
//
// WHAT IS WRITTEN. action:
//   record       -- a new incident on a sparring segment (exposure_id). Its
//                   facts are fixed once written. Every incident the route
//                   returns carries its notes (USA Boxing report on H2-H4;
//                   concussion information on H3); they never hold the save.
//   follow_up    -- any of the first day lost, the return date and a follow-up
//                   note. Each is set once; the first day lost and a later
//                   return may come in one write.
//   usab_report  -- the one tap on the USA Boxing report note: the date the
//                   report was filed (today unless given). Set once.
//   void         -- marks a record entered in error, with a reason. Gym admin
//                   only, by the session's own role, checked before the row is
//                   read; the row stays and reads as voided.
// There is no delete and no edit. GET lists both sides: the member's own
// rounds and a round where they were the partner and were hurt (member_side).
//
// An action on an id reads the row in the principal's own organization first,
// then checks standing on THAT row's athlete -- or, for follow_up and
// usab_report on a round whose athlete was deleted, on the partner when the
// partner was hurt (App Overwatch answer B on #2324). "Not yours" and "not
// real" are the same 404, so ids cannot be probed.
//
// STRICT BODY: every key must be one this route knows for that action.

const NO_STORE = { 'cache-control': 'private, no-store' };

const ACTION_FIELDS: Record<string, ReadonlySet<string>> = {
  record: new Set(['action', 'exposure_id', 'incident_type', 'involved', 'body_area', 'coach_note']),
  follow_up: new Set(['action', 'incident_id', 'time_loss_from', 'fully_available_on', 'follow_up_note']),
  usab_report: new Set(['action', 'incident_id', 'usab_report_filed_on']),
  void: new Set(['action', 'incident_id', 'reason']),
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requiredEnum<T extends string>(value: unknown, field: string, allowed: readonly T[]): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new ValidationError(`Unsupported ${field}: must be one of ${allowed.join(', ')}`);
  }
  return value as T;
}

function requiredText(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new ValidationError(`Missing ${field}`);
  return value.trim();
}

function optionalText(value: unknown, field: string, max: number): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new ValidationError(`Unsupported ${field}: must be text`);
  const text = value.trim();
  if (text.length > max) throw new ValidationError(`Unsupported ${field}: longer than ${max} characters`);
  return text;
}

function optionalDay(value: unknown, field: string): string | undefined {
  return value === undefined || value === null ? undefined : parseDay(value, field);
}

/** The row with what staff read from it: days lost, whose days they are, and its notes. What is SENT has no staff account id (recorded, voided, or any later step recorded by). */
function withReadings<T extends Pick<SparringIncidentRow, 'time_loss_from' | 'fully_available_on' | 'voided_at' | 'involved' | 'incident_type'>>(
  row: T,
  today: string,
) {
  return {
    ...withoutIncidentAccountIds(row),
    days_lost: readDaysLost(row, today),
    days_lost_count_against: daysLostCountAgainst(row),
    notes: notesForIncident(row.incident_type),
  };
}

async function standingOr404(
  principal: Parameters<typeof assertActorCanAccessAthlete>[0],
  athleteId: string,
  notFound: NotFoundError,
): Promise<void> {
  try {
    await assertActorCanAccessAthlete(principal, athleteId);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Forbidden')) throw notFound;
    throw error;
  }
}

/** The row, if it exists in this organization AND the caller has standing on its athlete; otherwise one 404. */
async function incidentForActor(
  principal: Parameters<typeof assertActorCanAccessAthlete>[0],
  incidentIdRaw: unknown,
): Promise<SparringIncidentRow> {
  const incidentId = requiredText(incidentIdRaw, 'incident_id');
  const notFound = new NotFoundError('Not found: no such sparring incident');
  if (!UUID.test(incidentId)) throw notFound;
  const row = await getSparringIncidentById(principal.organizationId, incidentId);
  if (!row) throw notFound;
  await standingOr404(principal, row.athlete_id, notFound);
  return row;
}

/**
 * The follow-up and the report tap (App Overwatch answer B on #2324): as
 * incidentForActor, and also a round whose athlete was deleted, when the
 * partner was hurt (involved partner or both) and the caller has standing on
 * the partner -- so the partner's own facts can still be recorded. (On a
 * "both" row the dates count for no one person, as before.) Void and the
 * reads keep incidentForActor's rule. `member` is whom the standing was
 * checked on: the store holds that member live until the write commits.
 */
async function incidentForFollowUp(
  principal: Parameters<typeof assertActorCanAccessAthlete>[0],
  incidentIdRaw: unknown,
): Promise<{ row: SparringIncidentForWrite; member: string; ownerDeleted: boolean }> {
  const incidentId = requiredText(incidentIdRaw, 'incident_id');
  const notFound = new NotFoundError('Not found: no such sparring incident');
  if (!UUID.test(incidentId)) throw notFound;
  const row = await getSparringIncidentForPartnerWrite(principal.organizationId, incidentId);
  if (!row) throw notFound;
  if (!row.athlete_deleted && row.athlete_id) {
    await standingOr404(principal, row.athlete_id, notFound);
    return { row, member: row.athlete_id, ownerDeleted: false };
  }
  if (!row.partner_athlete_id || row.involved === 'athlete') throw notFound;
  await standingOr404(principal, row.partner_athlete_id, notFound);
  return { row, member: row.partner_athlete_id, ownerDeleted: true };
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...SPARRING_INCIDENT_WRITER_ROLES]);
    const athleteId = request.nextUrl.searchParams.get('athlete_id')?.trim() ?? '';
    if (!athleteId) throw new ValidationError('Missing athlete_id');
    await assertActorCanAccessAthlete(principal, athleteId);
    const today = gymToday();
    const rows = await listSparringIncidents(principal.organizationId, athleteId);
    return NextResponse.json(
      {
        ok: true,
        today,
        // Both sides: the member's own rounds and, from the partner side, a
        // round where they were hurt. days_lost_count_for_member reads whose
        // days for the member asked about.
        incidents: rows.map((row) => ({ ...withReadings(row, today), days_lost_count_for_member: daysLostCountForMember(row) })),
      },
      { headers: NO_STORE },
    );
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...SPARRING_INCIDENT_WRITER_ROLES]);
    const actorRole = principal.role as SparringIncidentWriterRole;

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new ValidationError('Request body must be JSON.');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new ValidationError('Request body must be a JSON object.');
    }
    const input = body as Record<string, unknown>;
    const action = typeof input.action === 'string' ? input.action : '';
    const allowed = Object.hasOwn(ACTION_FIELDS, action) ? ACTION_FIELDS[action] : undefined;
    if (!allowed) throw new ValidationError('Unsupported action: must be record, follow_up, usab_report or void');
    const unknownKeys = Object.keys(input).filter((key) => !allowed.has(key));
    if (unknownKeys.length > 0) {
      throw new ValidationError(`Unsupported field(s) for ${action}: ${unknownKeys.join(', ')}`);
    }

    const today = gymToday();
    const actor = { organizationId: principal.organizationId, actorAccountId: principal.accountId, actorRole };

    if (action === 'record') {
      const exposureId = optionalText(input.exposure_id, 'exposure_id', 200);
      if (!exposureId) throw new ValidationError('Missing exposure_id');
      const incidentType = requiredEnum<IncidentType>(input.incident_type, 'incident_type', INCIDENT_TYPES);
      const involved = requiredEnum<Involved>(input.involved, 'involved', INVOLVED_VALUES);
      const bodyArea = input.body_area === undefined || input.body_area === null
        ? null
        : requiredEnum<BodyArea>(input.body_area, 'body_area', BODY_AREAS);
      const coachNote = optionalText(input.coach_note, 'coach_note', INCIDENT_NOTE_MAX);
      const notFound = new NotFoundError('Not found: no such sparring segment');
      const athleteId = await sparringSegmentAthlete(principal.organizationId, exposureId);
      if (!athleteId) throw notFound;
      await standingOr404(principal, athleteId, notFound);
      const row = await recordSparringIncident({ ...actor, exposureId, incidentType, involved, bodyArea, coachNote });
      // Backbone P14 (BB2-12): each note's showing recorded, full or badge. A
      // failure keeps the notes as they were and never fails the save.
      const notes = await sparringIncidentNotes({
        organizationId: principal.organizationId,
        shownToAccountId: principal.accountId,
        incident: row,
      }).catch(() => null);
      return NextResponse.json(
        { ok: true, incident: { ...withReadings(row, today), ...(notes ? { notes } : {}) } },
        { status: 201, headers: NO_STORE },
      );
    }

    if (action === 'void') {
      // The session's own role, before the row is read: a coach learns nothing
      // about the id. The database sees only the role label written with it.
      if (!isOrganizationAdminRole(principal.role)) {
        throw new ForbiddenError('Forbidden: only a gym admin can mark a sparring incident entered in error');
      }
      const reason = optionalText(input.reason, 'reason', INCIDENT_VOID_REASON_MAX);
      if (!reason) throw new ValidationError('Missing reason: say why this record was entered in error');
      const existing = await incidentForActor(principal, input.incident_id);
      const row = await voidSparringIncident({
        ...actor,
        incidentId: existing.incident_id,
        reason,
        actorRole: principal.role as SparringIncidentVoidRole,
      });
      if (!row) throw new NotFoundError('Not found: no such sparring incident');
      return NextResponse.json({ ok: true, incident: withReadings(row, today) }, { headers: NO_STORE });
    }

    const { row: existing, member, ownerDeleted } = await incidentForFollowUp(principal, input.incident_id);
    // A deleted segment athlete's id is not given back (deletion scope B), as on the list.
    const answer = (row: SparringIncidentRow) => NextResponse.json(
      { ok: true, incident: { ...withReadings(row, today), ...(ownerDeleted ? { athlete_id: null } : {}) } },
      { headers: NO_STORE },
    );

    if (action === 'follow_up') {
      const row = await recordIncidentFollowUp({
        ...actor,
        incidentId: existing.incident_id,
        member,
        timeLossFrom: optionalDay(input.time_loss_from, 'time_loss_from'),
        fullyAvailableOn: optionalDay(input.fully_available_on, 'fully_available_on'),
        followUpNote: optionalText(input.follow_up_note, 'follow_up_note', INCIDENT_NOTE_MAX) || undefined,
      });
      if (!row) throw new NotFoundError('Not found: no such sparring incident');
      return answer(row);
    }

    // usab_report. No date: the database writes the gym's today by its own clock.
    const row = await recordUsabReport({
      ...actor,
      incidentId: existing.incident_id,
      member,
      filedOn: optionalDay(input.usab_report_filed_on, 'usab_report_filed_on') ?? null,
    });
    if (!row) throw new NotFoundError('Not found: no such sparring incident');
    return answer(row);
  } catch (error) {
    return jsonError(error);
  }
}
