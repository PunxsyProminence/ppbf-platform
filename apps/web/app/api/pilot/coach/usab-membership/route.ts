import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { gymToday } from '@/src/server/pilot/competenceCohorts';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { parseDay } from '@/src/server/pilot/medicalRestrictions';
import {
  PASSBOOK_STATUSES,
  PROFESSIONAL_ANSWERS,
  USAB_MEMBERSHIP_TYPES,
  USAB_MEMBER_ID_MAX,
  USAB_STATUSES,
  USAB_WRITER_ROLES,
  type UsabWriterRole,
  readMembership,
  recordMembership,
} from '@/src/server/pilot/usabMembership';

export const runtime = 'nodejs';

// USA Boxing membership, staff side (Backbone P12 as SP-3; lane BB-2, PR
// BB2-10a).
//
// WHO. Coaches, organization admins and admins (plan PR #2309 "Permissions"),
// only on a member assertActorCanAccessAthlete admits (it refuses deleted
// members, other gyms' members, platform_owner and board). Athletes and
// parents stop at the role gate. The organization is the principal's own.
//
// action record: the member's whole USA Boxing record as the screen holds it.
// Every field is sent; null is not recorded (null, or unknown) -- never none,
// no or active. expected_recorded_at is the usab_recorded_at the screen read (null
// when none); a newer record on file is a 409. GET: the record, or null.
// Both answer with the gym's today, which the screen reads the expiry against.
// STRICT BODY: every key must be one this action knows.

const NO_STORE = { 'cache-control': 'private, no-store' };

const ACTION_FIELDS: Record<string, ReadonlySet<string>> = {
  record: new Set(['action', 'athlete_id', 'membership_type', 'also_masters', 'usab_member_id', 'usab_status',
    'usab_expires_on', 'passbook_status', 'competed_as_professional', 'expected_recorded_at']),
};
// Every fact is sent, null or not: a key left out never wipes a fact on file.
const RECORD_REQUIRED = ['membership_type', 'also_masters', 'usab_member_id', 'usab_status', 'usab_expires_on',
  'passbook_status', 'competed_as_professional', 'expected_recorded_at'];

const absent = (value: unknown) => value === undefined || value === null;

function requiredEnum<T extends string>(value: unknown, field: string, allowed: readonly T[]): T {
  if (!(allowed as readonly unknown[]).includes(value)) {
    throw new ValidationError(`Unsupported ${field}: must be one of ${allowed.join(', ')}`);
  }
  return value as T;
}

const optionalEnum = <T extends string>(value: unknown, field: string, allowed: readonly T[]): T | null =>
  (absent(value) ? null : requiredEnum(value, field, allowed));

/** C0 control characters and DEL, read by code point; and Unicode format characters (Cf: U+200B, U+202E...). */
function hasHiddenCharacters(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return /\p{Cf}/u.test(text);
}

function optionalText(value: unknown, field: string, max: number): string {
  if (absent(value)) return '';
  if (typeof value !== 'string') throw new ValidationError(`Unsupported ${field}: must be text`);
  const text = value.trim();
  if (text.length > max) throw new ValidationError(`Unsupported ${field}: longer than ${max} characters`);
  if (hasHiddenCharacters(text)) throw new ValidationError(`Unsupported ${field}: contains control or format characters`);
  return text;
}

function requiredAthleteId(value: unknown): string {
  const athleteId = optionalText(value, 'athlete_id', 200);
  if (!athleteId) throw new ValidationError('Missing athlete_id');
  return athleteId;
}

function recordInput(input: Record<string, unknown>) {
  const athleteId = requiredAthleteId(input.athlete_id);
  const missing = RECORD_REQUIRED.filter((key) => !Object.hasOwn(input, key));
  if (missing.length > 0) {
    throw new ValidationError(`Missing ${missing.join(', ')}: send every field of the record (null = not recorded)`);
  }
  const membershipType = requiredEnum(input.membership_type, 'membership_type', USAB_MEMBERSHIP_TYPES);
  if (!absent(input.also_masters) && typeof input.also_masters !== 'boolean') {
    throw new ValidationError('Unsupported also_masters: true, false or null (not recorded)');
  }
  const alsoMasters = absent(input.also_masters) ? null : (input.also_masters as boolean);
  if (alsoMasters !== null && membershipType !== 'athlete') {
    throw new ValidationError('Unsupported also_masters: only an athlete membership records whether it also holds a Masters membership; send null');
  }
  const usabExpiresOn = absent(input.usab_expires_on) ? null : parseDay(input.usab_expires_on, 'usab_expires_on');
  if (usabExpiresOn && !usabExpiresOn.endsWith('-12-31')) {
    throw new ValidationError('Unsupported usab_expires_on: a USA Boxing membership expires on 31 December');
  }
  const expected = input.expected_recorded_at;
  if (!absent(expected) && (typeof expected !== 'string' || !expected || expected.length > 64)) {
    throw new ValidationError('Unsupported expected_recorded_at: send the usab_recorded_at this record was read with, or null');
  }
  return {
    athleteId,
    membershipType,
    alsoMasters,
    // Trimmed; empty is not recorded.
    usabMemberId: optionalText(input.usab_member_id, 'usab_member_id', USAB_MEMBER_ID_MAX) || null,
    usabStatus: optionalEnum(input.usab_status, 'usab_status', USAB_STATUSES),
    usabExpiresOn,
    passbookStatus: optionalEnum(input.passbook_status, 'passbook_status', PASSBOOK_STATUSES) ?? 'unknown',
    competedAsProfessional: optionalEnum(input.competed_as_professional, 'competed_as_professional', PROFESSIONAL_ANSWERS) ?? 'unknown',
    expectedRecordedAt: absent(expected) ? null : (expected as string),
  };
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...USAB_WRITER_ROLES]);
    const athleteId = requiredAthleteId(request.nextUrl.searchParams.get('athlete_id'));
    await assertActorCanAccessAthlete(principal, athleteId);
    const membership = await readMembership(principal.organizationId, athleteId);
    return NextResponse.json({ ok: true, today: gymToday(), membership }, { headers: NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...USAB_WRITER_ROLES]);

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
    if (!allowed) throw new ValidationError('Unsupported action: must be record');
    const unknownKeys = Object.keys(input).filter((key) => !allowed.has(key));
    if (unknownKeys.length > 0) throw new ValidationError(`Unsupported field(s) for ${action}: ${unknownKeys.join(', ')}`);

    const fields = recordInput(input);
    await assertActorCanAccessAthlete(principal, fields.athleteId);
    const membership = await recordMembership({
      ...fields,
      organizationId: principal.organizationId,
      actorAccountId: principal.accountId,
      actorRole: principal.role as UsabWriterRole,
    });
    return NextResponse.json({ ok: true, today: gymToday(), membership }, { headers: NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}
