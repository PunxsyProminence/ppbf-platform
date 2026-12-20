import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, isOrganizationAdminRole, requireRole } from '@/src/server/pilot/access';
import {
  type AthletePhysicalRow,
  EKG_RESULTS,
  PHYSICAL_FORM_KINDS,
  PHYSICAL_NOTE_MAX,
  PHYSICAL_SIGNERS,
  PHYSICAL_VOID_REASON_MAX,
  PHYSICAL_WRITER_ROLES,
  type PhysicalOutcome,
  type PhysicalVoidRole,
  type PhysicalWriterRole,
  getPhysicalById,
  listPhysicals,
  physicalReading,
  recordPhysical,
  rescindPhysical,
  voidPhysical,
} from '@/src/server/pilot/athletePhysicals';
import { gymToday } from '@/src/server/pilot/competenceCohorts';
import { ForbiddenError, NotFoundError, ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { parseDay } from '@/src/server/pilot/medicalRestrictions';
import { withoutRecordKeeperAccountIds } from '@/src/server/pilot/withoutRecordKeeperAccountIds';

export const runtime = 'nodejs';

// Athlete physicals, staff side (Backbone P12; lane BB-2, PR BB2-10b).
//
// WHO. Coaches, organization admins and admins (plan PR #2309 "Permissions"),
// and for each request only on a member assertActorCanAccessAthlete admits.
// Athletes and parents stop at the role gate; there is no member or parent
// read here. The organization is always the principal's own.
//
// WHAT IS WRITTEN. action:
//   record  -- a physical: the form, exam date, signer, the outcome as printed
//              (none on a commission physical, Q7 A), Masters only the eye exam
//              and the EKG (result and date together), a short note.
//   rescind -- the date a physician rescinded a clearance, once.
//   void    -- gym admin only, by the session's own role, checked before the
//              row is read; needs a reason.
// Facts are never edited and nothing is deleted. Every time is the database's.
// GET returns the member's physicals and the reading per kind: "cleared" is
// derived, never stored, and no record reads "no physical on file".
//
// An action on an id reads the row in the principal's own organization first,
// then checks standing on THAT row's member. "Not yours" and "not real" are
// the same 404. STRICT BODY: every key must be one this action knows.

const NO_STORE = { 'cache-control': 'private, no-store' };

const ACTION_FIELDS: Record<string, ReadonlySet<string>> = {
  record: new Set(['action', 'athlete_id', 'form_kind', 'exam_date', 'signer_credential', 'outcome', 'eye_exam_on',
    'ekg_result', 'ekg_on', 'note']),
  rescind: new Set(['action', 'physical_id', 'rescinded_on']),
  void: new Set(['action', 'physical_id', 'reason']),
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const absent = (value: unknown) => value === undefined || value === null;

function requiredEnum<T extends string>(value: unknown, field: string, allowed: readonly T[]): T {
  if (!(allowed as readonly unknown[]).includes(value)) {
    throw new ValidationError(`Unsupported ${field}: must be one of ${allowed.join(', ')}`);
  }
  return value as T;
}

const optionalEnum = <T extends string>(value: unknown, field: string, allowed: readonly T[]): T | null =>
  (absent(value) ? null : requiredEnum(value, field, allowed));

/** A real day, not before 1900 (input validation, not a gate). */
function day(value: unknown, field: string): string {
  const parsed = parseDay(value, field);
  if (parsed < '1900-01-01') throw new ValidationError(`Unsupported ${field}: before 1900`);
  return parsed;
}

const optionalDay = (value: unknown, field: string): string | null => (absent(value) ? null : day(value, field));

/** C0 control characters and DEL; a note may keep its line breaks and tabs. Read by code point, not a regex. */
function hasControlCharacters(text: string, lines: boolean): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (lines && (code === 0x09 || code === 0x0a || code === 0x0d)) continue;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function optionalText(value: unknown, field: string, max: number, lines = false): string {
  if (absent(value)) return '';
  if (typeof value !== 'string') throw new ValidationError(`Unsupported ${field}: must be text`);
  const text = value.trim();
  if (text.length > max) throw new ValidationError(`Unsupported ${field}: longer than ${max} characters`);
  if (hasControlCharacters(text, lines)) throw new ValidationError(`Unsupported ${field}: contains control characters`);
  return text;
}

/** The member's physicals and the reading per kind, on the gym's today. */
async function physicalsOf(organizationId: string, athleteId: string) {
  const today = gymToday();
  const physicals = await listPhysicals(organizationId, athleteId);
  // The reading is made from the whole rows; what is SENT has no staff account id (recorded, rescinded or voided by): the screen reads the roles, dates and reason.
  return { today, physicals: physicals.map(withoutRecordKeeperAccountIds), reading: physicalReading(physicals, today) };
}

/** The row, if it exists in this organization AND the caller has standing on its member; otherwise one 404. */
async function physicalForActor(principal: Parameters<typeof assertActorCanAccessAthlete>[0], physicalIdRaw: unknown): Promise<AthletePhysicalRow> {
  const notFound = new NotFoundError('Not found: no such physical');
  const physicalId = typeof physicalIdRaw === 'string' ? physicalIdRaw.trim() : '';
  if (!UUID.test(physicalId)) throw notFound;
  const row = await getPhysicalById(principal.organizationId, physicalId);
  if (!row) throw notFound;
  try {
    await assertActorCanAccessAthlete(principal, row.athlete_id);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Forbidden')) throw notFound;
    throw error;
  }
  return row;
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...PHYSICAL_WRITER_ROLES]);
    const athleteId = optionalText(request.nextUrl.searchParams.get('athlete_id'), 'athlete_id', 200);
    if (!athleteId) throw new ValidationError('Missing athlete_id');
    await assertActorCanAccessAthlete(principal, athleteId);
    return NextResponse.json({ ok: true, ...(await physicalsOf(principal.organizationId, athleteId)) }, { headers: NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...PHYSICAL_WRITER_ROLES]);
    const actorRole = principal.role as PhysicalWriterRole;

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new ValidationError('Request body must be JSON.');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ValidationError('Request body must be a JSON object.');
    const input = body as Record<string, unknown>;
    const action = typeof input.action === 'string' ? input.action : '';
    const allowed = Object.hasOwn(ACTION_FIELDS, action) ? ACTION_FIELDS[action] : undefined;
    if (!allowed) throw new ValidationError('Unsupported action: must be record, rescind or void');
    const unknownKeys = Object.keys(input).filter((key) => !allowed.has(key));
    if (unknownKeys.length > 0) throw new ValidationError(`Unsupported field(s) for ${action}: ${unknownKeys.join(', ')}`);

    const actor = { organizationId: principal.organizationId, actorAccountId: principal.accountId, actorRole };
    let row: AthletePhysicalRow | null;

    if (action === 'record') {
      const athleteId = optionalText(input.athlete_id, 'athlete_id', 200);
      if (!athleteId) throw new ValidationError('Missing athlete_id');
      // The outcome is checked as text here; the store's per-form sentence answers a wrong value.
      if (!absent(input.outcome) && typeof input.outcome !== 'string') throw new ValidationError('Unsupported outcome: must be text');
      const fields = {
        athleteId,
        formKind: requiredEnum(input.form_kind, 'form_kind', PHYSICAL_FORM_KINDS),
        examDate: day(input.exam_date, 'exam_date'),
        signerCredential: requiredEnum(input.signer_credential, 'signer_credential', PHYSICAL_SIGNERS),
        outcome: ((input.outcome as string | null | undefined)?.trim() || null) as PhysicalOutcome | null,
        eyeExamOn: optionalDay(input.eye_exam_on, 'eye_exam_on'),
        ekgResult: optionalEnum(input.ekg_result, 'ekg_result', EKG_RESULTS),
        ekgOn: optionalDay(input.ekg_on, 'ekg_on'),
        note: optionalText(input.note, 'note', PHYSICAL_NOTE_MAX, true),
      };
      await assertActorCanAccessAthlete(principal, athleteId);
      row = await recordPhysical({ ...actor, ...fields });
    } else if (action === 'void') {
      // The session's own role, before the row is read: a coach learns nothing about the id.
      if (!isOrganizationAdminRole(principal.role)) {
        throw new ForbiddenError('Forbidden: only a gym admin can mark a physical entered in error');
      }
      const reason = optionalText(input.reason, 'reason', PHYSICAL_VOID_REASON_MAX, true);
      if (!reason) throw new ValidationError('Missing reason: say why this record was entered in error');
      const existing = await physicalForActor(principal, input.physical_id);
      row = await voidPhysical({ ...actor, physicalId: existing.physical_id, reason, actorRole: principal.role as PhysicalVoidRole });
    } else {
      const rescindedOn = day(input.rescinded_on, 'rescinded_on');
      const existing = await physicalForActor(principal, input.physical_id);
      row = await rescindPhysical({ ...actor, physicalId: existing.physical_id, rescindedOn });
    }
    if (!row) throw new NotFoundError('Not found: no such physical');
    const { today, reading } = await physicalsOf(principal.organizationId, row.athlete_id);
    return NextResponse.json({ ok: true, today, physical: withoutRecordKeeperAccountIds(row), reading }, { status: action === 'record' ? 201 : 200, headers: NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}
