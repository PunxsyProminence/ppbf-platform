import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, isOrganizationAdminRole, requireRole } from '@/src/server/pilot/access';
import {
  BOUT_METHODS,
  BOUT_RESULTS,
  BOUT_TEXT_MAX,
  BOUT_TYPES,
  BOUT_VOID_REASON_MAX,
  BOUT_WRITER_ROLES,
  type BoutMethod,
  type BoutRecordRow,
  type BoutResult,
  type BoutType,
  type BoutVoidRole,
  type BoutWriterRole,
  GLOVE_OZ,
  HEADGEAR_VALUES,
  POST_BOUT_PRESENTATIONS,
  RESTRICTION_ANSWERS,
  RESTRICTION_ASKED_METHODS,
  type RestrictionAnswer,
  SANCTIONING_BODY_MAX,
  answerBoutRestriction,
  getBoutById,
  linkBoutRestriction,
  listBouts,
  readThirdKnockout,
  recordBout,
  voidBout,
} from '@/src/server/pilot/boutRecords';
import { ForbiddenError, NotFoundError, ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { parseDay } from '@/src/server/pilot/medicalRestrictions';
import { withoutBoutAccountIds } from '@/src/server/pilot/withoutBoutAccountIds';

export const runtime = 'nodejs';

// Bout records, staff side (Backbone P8; lane BB-2, PR BB2-8).
//
// WHO. Coaches, organization admins and admins (plan PR #2309 "Permissions"),
// and for each request only on a member assertActorCanAccessAthlete admits.
// Athletes and parents stop at the role gate. The organization is always the
// principal's own.
//
// WHAT IS WRITTEN. action:
//   record             -- a bout. Linked to a competition entry, it reads the
//                         entry's result (plan Q5 A) and is dated the
//                         competition's day; unlinked, it carries its own
//                         result, and a loss needs its lesson. On a KO, RSC or
//                         RSC-I bout, whatever the result, "was a restriction
//                         issued?" is yes, no or unknown (not sent = unknown).
//   answer_restriction -- that answer from unknown to yes or no, once.
//   link_restriction   -- the P22 restriction an outside body issued, once.
//   void               -- gym admin only, by the session's own role, checked
//                         before the row is read; needs a reason.
// Facts are never edited and nothing is deleted. Every time is the database's.
// GET returns the member's bouts with the third-knockout reading.
//
// An action on an id reads the row in the principal's own organization first,
// then checks standing on THAT row's member. "Not yours" and "not real" are
// the same 404. STRICT BODY: every key must be one this action knows.

const NO_STORE = { 'cache-control': 'private, no-store' };

const ACTION_FIELDS: Record<string, ReadonlySet<string>> = {
  record: new Set(['action', 'athlete_id', 'entry_id', 'bout_date', 'sanctioning_body', 'bout_type', 'scheduled_rounds',
    'round_length_sec', 'rounds_completed', 'method', 'result', 'lesson_note', 'headgear', 'glove_oz',
    'post_bout_presentation', 'coach_note', 'restriction_issued']),
  answer_restriction: new Set(['action', 'bout_id', 'restriction_issued']),
  link_restriction: new Set(['action', 'bout_id', 'restriction_id']),
  void: new Set(['action', 'bout_id', 'reason']),
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const absent = (value: unknown) => value === undefined || value === null;

function requiredEnum<T extends string | number>(value: unknown, field: string, allowed: readonly T[]): T {
  if (!(allowed as readonly unknown[]).includes(value)) {
    throw new ValidationError(`Unsupported ${field}: must be one of ${allowed.join(', ')}`);
  }
  return value as T;
}

const optionalEnum = <T extends string | number>(value: unknown, field: string, allowed: readonly T[]): T | null =>
  (absent(value) ? null : requiredEnum(value, field, allowed));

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
  if (hasControlCharacters(text, lines)) {
    throw new ValidationError(`Unsupported ${field}: contains control characters`);
  }
  return text;
}

function optionalInteger(value: unknown, field: string, min: number, max: number): number | null {
  if (absent(value)) return null;
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
    throw new ValidationError(`Unsupported ${field}: a whole number from ${min} to ${max}`);
  }
  return value as number;
}

/** The bouts with the reading staff need from them. What is SENT has no staff account id (recorded, voided, restriction answered or linked by): the screen reads the roles, dates and restriction fields. */
function withReadings(rows: BoutRecordRow[]) {
  return rows.map((row) => ({ ...withoutBoutAccountIds(row), third_knockout: readThirdKnockout(row, rows) }));
}

async function readingsFor(organizationId: string, row: BoutRecordRow) {
  const rows = await listBouts(organizationId, row.athlete_id);
  return withReadings(rows).find((bout) => bout.bout_id === row.bout_id) ?? { ...withoutBoutAccountIds(row), third_knockout: null };
}

/** The row, if it exists in this organization AND the caller has standing on its member; otherwise one 404. */
async function boutForActor(principal: Parameters<typeof assertActorCanAccessAthlete>[0], boutIdRaw: unknown): Promise<BoutRecordRow> {
  const notFound = new NotFoundError('Not found: no such bout record');
  const boutId = typeof boutIdRaw === 'string' ? boutIdRaw.trim() : '';
  if (!UUID.test(boutId)) throw notFound;
  const row = await getBoutById(principal.organizationId, boutId);
  if (!row) throw notFound;
  try {
    await assertActorCanAccessAthlete(principal, row.athlete_id);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Forbidden')) throw notFound;
    throw error;
  }
  return row;
}

function recordInput(input: Record<string, unknown>) {
  const entryId = optionalText(input.entry_id, 'entry_id', 200) || null;
  const method = requiredEnum<BoutMethod>(input.method, 'method', BOUT_METHODS);
  const boutType = requiredEnum<BoutType>(input.bout_type, 'bout_type', BOUT_TYPES);
  const result = optionalEnum<BoutResult>(input.result, 'result', BOUT_RESULTS);
  const lessonNote = optionalText(input.lesson_note, 'lesson_note', BOUT_TEXT_MAX, true);
  if (entryId && (result || lessonNote)) {
    throw new ValidationError("Unsupported result: a bout linked to a competition entry reads the entry's result; record it on the entry");
  }
  if (!entryId && !result) throw new ValidationError('Missing result: a bout not linked to a competition entry records its own');
  if (result === 'lost' && !lessonNote) throw new ValidationError('Missing lesson_note: a loss cannot be recorded without its lesson');
  if (method === 'dev_bout' && (boutType !== 'developmental' || entryId || result !== 'no_decision')) {
    throw new ValidationError('Unsupported method: a Dev Bout is developmental, unlinked, with the result no decision');
  }
  if (result === 'no_decision' && boutType !== 'developmental') {
    throw new ValidationError('Unsupported result: no decision is for a developmental bout');
  }
  const asked = (RESTRICTION_ASKED_METHODS as readonly string[]).includes(method);
  if (!asked && !absent(input.restriction_issued)) {
    throw new ValidationError('Unsupported restriction_issued: asked on a KO, RSC or RSC-I bout only');
  }
  const scheduledRounds = optionalInteger(input.scheduled_rounds, 'scheduled_rounds', 1, 15);
  const roundsCompleted = optionalInteger(input.rounds_completed, 'rounds_completed', 0, 15);
  if (roundsCompleted === null) throw new ValidationError('Missing rounds_completed');
  if (scheduledRounds !== null && roundsCompleted > scheduledRounds) {
    throw new ValidationError('Unsupported rounds_completed: more than the rounds scheduled');
  }
  return {
    athleteId: optionalText(input.athlete_id, 'athlete_id', 200),
    entryId,
    boutDate: absent(input.bout_date) ? null : parseDay(input.bout_date, 'bout_date'),
    sanctioningBody: optionalText(input.sanctioning_body, 'sanctioning_body', SANCTIONING_BODY_MAX) || null,
    boutType,
    scheduledRounds,
    roundLengthSec: optionalInteger(input.round_length_sec, 'round_length_sec', 30, 300),
    roundsCompleted,
    method,
    result,
    lessonNote,
    headgear: optionalEnum(input.headgear, 'headgear', HEADGEAR_VALUES) ?? 'unknown',
    gloveOz: optionalEnum<number>(input.glove_oz, 'glove_oz', GLOVE_OZ),
    postBoutPresentation: optionalEnum(input.post_bout_presentation, 'post_bout_presentation', POST_BOUT_PRESENTATIONS),
    coachNote: optionalText(input.coach_note, 'coach_note', BOUT_TEXT_MAX, true),
    // Not sent is unknown, never no.
    restrictionIssued: asked ? optionalEnum<RestrictionAnswer>(input.restriction_issued, 'restriction_issued', RESTRICTION_ANSWERS) ?? 'unknown' : null,
  };
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...BOUT_WRITER_ROLES]);
    const athleteId = request.nextUrl.searchParams.get('athlete_id')?.trim() ?? '';
    if (!athleteId) throw new ValidationError('Missing athlete_id');
    await assertActorCanAccessAthlete(principal, athleteId);
    const rows = await listBouts(principal.organizationId, athleteId);
    return NextResponse.json({ ok: true, bouts: withReadings(rows) }, { headers: NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...BOUT_WRITER_ROLES]);
    const actorRole = principal.role as BoutWriterRole;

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
    if (!allowed) throw new ValidationError('Unsupported action: must be record, answer_restriction, link_restriction or void');
    const unknownKeys = Object.keys(input).filter((key) => !allowed.has(key));
    if (unknownKeys.length > 0) throw new ValidationError(`Unsupported field(s) for ${action}: ${unknownKeys.join(', ')}`);

    const actor = { organizationId: principal.organizationId, actorAccountId: principal.accountId, actorRole };

    if (action === 'record') {
      const fields = recordInput(input);
      if (!fields.athleteId) throw new ValidationError('Missing athlete_id');
      await assertActorCanAccessAthlete(principal, fields.athleteId);
      const row = await recordBout({ ...actor, ...fields });
      return NextResponse.json({ ok: true, bout: await readingsFor(principal.organizationId, row) }, { status: 201, headers: NO_STORE });
    }

    let row: BoutRecordRow | null;
    if (action === 'void') {
      // The session's own role, before the row is read: a coach learns nothing about the id.
      if (!isOrganizationAdminRole(principal.role)) {
        throw new ForbiddenError('Forbidden: only a gym admin can mark a bout record entered in error');
      }
      const reason = optionalText(input.reason, 'reason', BOUT_VOID_REASON_MAX, true);
      if (!reason) throw new ValidationError('Missing reason: say why this record was entered in error');
      const existing = await boutForActor(principal, input.bout_id);
      row = await voidBout({ ...actor, boutId: existing.bout_id, reason, actorRole: principal.role as BoutVoidRole });
    } else if (action === 'answer_restriction') {
      const answer = requiredEnum(input.restriction_issued, 'restriction_issued', ['yes', 'no'] as const);
      const existing = await boutForActor(principal, input.bout_id);
      row = await answerBoutRestriction({ ...actor, boutId: existing.bout_id, answer });
    } else {
      const restrictionId = typeof input.restriction_id === 'string' ? input.restriction_id.trim() : '';
      if (!UUID.test(restrictionId)) throw new ValidationError('Unsupported restriction_id: not a restriction id');
      const existing = await boutForActor(principal, input.bout_id);
      row = await linkBoutRestriction({ ...actor, boutId: existing.bout_id, restrictionId });
    }
    if (!row) throw new NotFoundError('Not found: no such bout record');
    return NextResponse.json({ ok: true, bout: await readingsFor(principal.organizationId, row) }, { headers: NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}
