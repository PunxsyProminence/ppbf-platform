import { NextResponse, type NextRequest } from 'next/server';

import { isMinor } from '@/src/lib/minorAge';
import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import {
  PPBF_ASSESSMENT_PROTOCOLS,
  SKILL_RATING_LEVELS,
  listAthleteAssessmentHistory,
  type AssessmentHistoryEntry,
} from '@/src/server/pilot/assessmentResults';
import { queryOne } from '@/src/server/pilot/db';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { listMobilityReadings, type MobilityReading } from '@/src/server/pilot/mobilityTests';
import { SKILL_FAMILY_NAMES } from '@/src/server/pilot/skillFamilies';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * AN ADULT ATHLETE'S OWN ASSESSMENT RESULTS, READ ONLY (ADULTTESTS-1, 20D-F1).
 *
 * Jason's 20D-F1 "A: Yes, read only (Recommended)" (App Overwatch's card,
 * 2026-12-10): adults (18+) see their own assessment results, read only; youth
 * stay as they are. It updates OD-2026-10-13-019 ("C: Keep all") for adults
 * only, so a minor's Assessments tab keeps its placeholder.
 *
 * WHO. The athlete role only; every other role gets requireRole's refusal,
 * which is about the role and names no record. The subject is always the
 * session's own athlete. An `athlete_id` parameter is not needed; one that is
 * not the caller's own is refused.
 *
 * ADULTS ONLY. The stored date of birth is read here and passed to isMinor()
 * (src/lib/minorAge.ts), on the gym's calendar day. An unknown or unreadable
 * date counts as a minor (OD-2026-10-04-010). The date never leaves this
 * function: it is not in the response, a log line or an error.
 *
 * ONE REFUSAL. No linked athlete record, another athlete's id, a record that is
 * gone or in another gym, a minor and an unknown age all get the same status
 * and the same body, so the answer says nothing about which it was.
 *
 * RESULTS ONLY, BY AN ALLOWLIST built below, never a spread of the module's
 * entry. Not sent: the staff note (conditions_note; staff-only by Jason's ATHL-1
 * Q2 ruling, quoted at assessmentResults.ts and restated at mobilityTests.ts,
 * and by intake.ts assessmentColumnsForReader), the assessor's role, ids and
 * record times, the coach's "lower than before" list and its review notes, the
 * catalog's protocols, methods and gym settings, and any account id. Sent on
 * purpose: each result's test name. For a mobility reading that is the gym's
 * own name for the test (pilot.assessment_protocols.name, one list per gym,
 * not per athlete); a reading cannot be read without it. A result whose stored
 * number is missing or unreadable is left out rather than shown as nothing.
 *
 * READ-ONLY. No verb writes; no audit row is written, as the sibling athlete
 * reads write none (skill-progression).
 */

const REFUSAL_BODY = { error: 'Not available.', code: 'ASSESSMENTS_NOT_AVAILABLE' } as const;

const NO_STORE = { 'Cache-Control': 'private, no-store' } as const;

function refusal(): NextResponse {
  return NextResponse.json(REFUSAL_BODY, { status: 403, headers: NO_STORE });
}

/** assertActorCanAccessAthlete refuses with an Error whose message starts "Forbidden"; anything else is a fault. */
function isGateRefusal(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith('Forbidden');
}

function hasNumber(result: OwnAssessmentResult): boolean {
  return Number.isFinite('value' in result ? result.value : result.level);
}

const PROTOCOL_NAMES = new Map(PPBF_ASSESSMENT_PROTOCOLS.map((p) => [p.protocol_id, p.name]));

/** What one result says to the athlete. Nothing else of the stored row. */
export type OwnAssessmentResult =
  | { kind: 'jump'; test: string; administered_on: string; value: number; unit: 'cm' }
  | {
    kind: 'timed';
    test: string;
    administered_on: string;
    value: number;
    unit: 's';
    side: 'left' | 'right' | 'none';
    method: string;
    best_of: number;
  }
  | { kind: 'shuttle'; test: string; administered_on: string; level: number; shuttle: number | null }
  | { kind: 'skill_rating'; test: string; administered_on: string; level: number; level_label: string | null }
  | { kind: 'mobility'; test: string; administered_on: string; value: number; unit: string; side: 'left' | 'right' | 'none' };

export interface OwnAssessmentsResponse {
  ok: true;
  results: OwnAssessmentResult[];
  results_truncated: boolean;
  mobility: OwnAssessmentResult[];
  mobility_truncated: boolean;
  mobility_unavailable: boolean;
}

function fromHistory(entry: AssessmentHistoryEntry): OwnAssessmentResult {
  const test = PROTOCOL_NAMES.get(entry.protocol_id) ?? 'Assessment';
  const administered_on = entry.administered_on;
  switch (entry.kind) {
    case 'jump':
      return { kind: 'jump', test, administered_on, value: entry.value, unit: 'cm' };
    case 'timed':
      return {
        kind: 'timed',
        test,
        administered_on,
        value: entry.value,
        unit: 's',
        side: entry.timing?.side ?? 'none',
        method: entry.timing?.method ?? '',
        best_of: entry.timing?.best_of ?? 1,
      };
    case 'shuttle':
      return { kind: 'shuttle', test, administered_on, level: entry.value, shuttle: entry.shuttle !== null && Number.isFinite(entry.shuttle) ? entry.shuttle : null };
    case 'skill_rating':
    default:
      return {
        kind: 'skill_rating',
        test: entry.skill_family_id ? SKILL_FAMILY_NAMES[entry.skill_family_id] ?? test : test,
        administered_on,
        level: entry.value,
        level_label: SKILL_RATING_LEVELS.find((l) => l.level === entry.value)?.label ?? null,
      };
  }
}

function fromMobility(reading: MobilityReading): OwnAssessmentResult {
  return {
    kind: 'mobility',
    test: reading.test_name,
    administered_on: reading.administered_on,
    value: reading.value,
    unit: reading.unit,
    side: reading.side,
  };
}

/** True only for a live athlete row in this gym whose stored date of birth says 18 or over today. */
async function isAdultHere(organizationId: string, athleteId: string): Promise<boolean> {
  const row = await queryOne<{ dob: string | null }>(
    `select to_char(dob, 'YYYY-MM-DD') as dob
       from pilot.athletes
      where organization_id = $1 and athlete_id = $2 and deleted_at is null`,
    [organizationId, athleteId],
  );
  return row !== null && row !== undefined && !isMinor(row.dob, new Date());
}

export async function GET(request: NextRequest) {
  let principal;
  try {
    principal = await requirePrincipal(request);
    requireRole(principal, ['athlete']);
  } catch (error) {
    return jsonError(error);
  }

  try {
    const athleteId = principal.athleteId;
    if (!athleteId) return refusal();
    const asked = request.nextUrl.searchParams.get('athlete_id');
    if (asked !== null && asked !== athleteId) return refusal();

    try {
      await assertActorCanAccessAthlete(principal, athleteId);
    } catch (gateError) {
      // A refusal is the one refusal. A database fault is not a refusal: it goes
      // to the 500 below, so an outage is not mistaken for "not an adult".
      if (isGateRefusal(gateError)) return refusal();
      throw gateError;
    }
    if (!(await isAdultHere(principal.organizationId, athleteId))) return refusal();

    const { entries, truncated } = await listAthleteAssessmentHistory(principal.organizationId, athleteId);
    const mobility = await listMobilityReadings(principal.organizationId, athleteId).then(
      (read) => ({
        mobility: read.readings.map(fromMobility).filter(hasNumber),
        mobility_truncated: read.truncated,
        mobility_unavailable: false,
      }),
      (error: unknown) => {
        console.error('athlete assessments: mobility read failed', error instanceof Error ? error.name : 'unknown');
        return { mobility: [], mobility_truncated: false, mobility_unavailable: true };
      },
    );

    const body: OwnAssessmentsResponse = {
      ok: true,
      results: entries.map(fromHistory).filter(hasNumber),
      results_truncated: truncated,
      ...mobility,
    };
    return NextResponse.json(body, { headers: NO_STORE });
  } catch (error) {
    // A database fault is not a refusal; it says nothing about the record either.
    console.error('athlete assessments: read failed', error instanceof Error ? error.name : 'unknown');
    return NextResponse.json({ error: 'Unable to load assessment results.' }, { status: 500, headers: NO_STORE });
  }
}
