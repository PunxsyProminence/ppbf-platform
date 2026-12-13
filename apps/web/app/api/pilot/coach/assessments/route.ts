import { NextResponse, type NextRequest } from 'next/server';

import { gymDayIso } from '@/src/lib/gymTime';
import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import {
  JUMP_PROTOCOL_IDS,
  PPBF_ASSESSMENT_PROTOCOLS,
  SKILL_RATING_LEVELS,
  TIMED_PROTOCOL_IDS,
  TIMED_TEST_RULES,
  TIMING_METHODS,
  ensurePpbfAssessmentProtocols,
  listAthleteAssessmentHistory,
  recordJumpResult,
  recordSkillRatings,
  recordTimedTestResult,
} from '@/src/server/pilot/assessmentResults';
import { parseOptionalRequestKey } from '@/src/server/pilot/assessmentRequestKey';
import { ValidationError } from '@/src/server/pilot/errors';
import { listImportedTestResults, listImportedTests, recordImportedTestResult } from '@/src/server/pilot/importedTestResults';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import {
  MOBILITY_METHODS,
  MOBILITY_UNITS,
  addMobilityTest,
  ensureMobilityStarterTests,
  listMobilityReadings,
  listMobilityTests,
  recordMobilityReadings,
  setMobilityTestActive,
} from '@/src/server/pilot/mobilityTests';
import { SKILL_FAMILY_IDS, SKILL_FAMILY_NAMES } from '@/src/server/pilot/skillFamilies';
import { listSkillRatingPairReviews, recordSkillRatingPairReview } from '@/src/server/pilot/skillRatingPairReviews';
import { listSkillRatingsWentBack } from '@/src/server/pilot/skillRatingWentBack';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Jump test and coach skill ratings for ONE athlete (map items 7-8).
//
// GATE: the same pair every athlete write uses -- a staff role, then
// assertActorCanAccessAthlete (a coach or an organization admin reaches the
// organization's live athletes; access.ts, the whole-gym rule of 2026-10-12). The
// organization is always the principal's own; there is no organization_id
// parameter. Soft-deleted athletes are refused by the gate and again by the
// module.
//
// OWN RECORD ONLY. GET takes exactly one athlete_id and returns that athlete's
// history. There is no roster-wide read, no comparison and no combined score.
//
// MOBILITY (lane PHYS-1a, mobilityTests.ts): the same gate, the same roles.
// GET adds the gym's mobility tests and the athlete's mobility readings; POST
// adds three kinds -- record readings, add a test, take a test off or put it
// back. The test-list kinds change only this gym's ppbf-mobility- rows.
//
// LOWER THAN AN EARLIER RATING (lane SKREG-1, skillRatingWentBack.ts): GET
// adds skill_ratings_went_back for the same one athlete, read in the
// principal's organization, carrying no account id. Information for the
// coach, not an alert. A failed read leaves the history standing and sets
// skill_ratings_went_back_unavailable instead.
//
// MARKED REVIEWED (lane SKREG-2b, skillRatingPairReviews.ts): each shown pair
// carries `reviews` (who, when, the note; no account id). A failed reviews
// read leaves the pairs standing with `reviews` absent and sets
// skill_rating_reviews_unavailable. POST kind 'skill_rating_pair_review'
// records one mark on a pair shown now, behind the same gate; it changes no
// rating.
//
// TIMED TESTS (lane ATHL-1, assessmentResults.ts): the same gate, the same roles.
// GET's catalog adds timed_protocols and timing_methods; the times themselves are
// entries of `history` (kind 'timed'). POST kind 'timed_test' records a 10-m
// sprint, 505 or 4 x 10 m shuttle time, after the same protocol ensure as a jump.

const ASSESSMENT_ROLES = ['coach', 'organization_admin', 'admin'] as const;

function requireAthleteId(value: unknown): string {
  const athleteId = typeof value === 'string' ? value.trim() : '';
  if (!athleteId) throw new ValidationError('Missing athlete_id.');
  return athleteId;
}

function catalog() {
  return {
    // The jump picker offers the jumps only; the shuttle is recorded on the test-day form.
    jump_protocols: PPBF_ASSESSMENT_PROTOCOLS
      .filter((p) => (JUMP_PROTOCOL_IDS as readonly string[]).includes(p.protocol_id))
      .map((p) => ({ protocol_id: p.protocol_id, name: p.name, summary: p.protocol_summary, equipment: p.equipment_needed })),
    timed_protocols: PPBF_ASSESSMENT_PROTOCOLS
      .filter((p) => (TIMED_PROTOCOL_IDS as readonly string[]).includes(p.protocol_id))
      .map((p) => {
        const rules = TIMED_TEST_RULES[p.protocol_id as (typeof TIMED_PROTOCOL_IDS)[number]];
        return {
          protocol_id: p.protocol_id, name: p.name, summary: p.protocol_summary, equipment: p.equipment_needed,
          sided: rules.sided, best_of: rules.bestOf, max_seconds: rules.maxSeconds,
        };
      }),
    timing_methods: TIMING_METHODS,
    skill_families: SKILL_FAMILY_IDS.map((id) => ({ skill_family_id: id, name: SKILL_FAMILY_NAMES[id] })),
    rating_levels: SKILL_RATING_LEVELS,
  };
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...ASSESSMENT_ROLES]);
    const athleteId = requireAthleteId(request.nextUrl.searchParams.get('athlete_id'));
    await assertActorCanAccessAthlete(principal, athleteId);

    // Read-only: no ensure here. Before the first write the gym has no
    // protocol rows, and the history is simply empty.
    const { entries, truncated } = await listAthleteAssessmentHistory(principal.organizationId, athleteId);
    // SKREG-1: started now, so it runs beside the mobility read rather than after it.
    const wentBackRead = listSkillRatingsWentBack(principal.organizationId, athleteId, principal.accountId).then(
      (items) => listSkillRatingPairReviews(principal.organizationId, athleteId, items, principal.accountId).then(
        (reviewed) => ({ skill_ratings_went_back: reviewed }),
        (error: unknown) => {
          console.error('coach assessments: reviews read failed', error instanceof Error ? error.name : 'unknown');
          return { skill_ratings_went_back: items, skill_rating_reviews_unavailable: true };
        },
      ),
      (error: unknown) => {
        console.error('coach assessments: went-back read failed', error instanceof Error ? error.name : 'unknown');
        return { skill_ratings_went_back_unavailable: true };
      },
    );
    // A failed mobility read leaves the jump and rating history standing: the mobility
    // fields are then absent and mobility_unavailable is true, which the panel shows as such.
    const mobility = await Promise.all([
      listMobilityTests(principal.organizationId),
      listMobilityReadings(principal.organizationId, athleteId),
    ]).then(([tests, read]) => ({
      mobility_tests: tests,
      mobility_methods: MOBILITY_METHODS,
      mobility_units: MOBILITY_UNITS.map(({ id, label }) => ({ id, label })),
      mobility_readings: read.readings,
      mobility_readings_truncated: read.truncated,
    }), (error: unknown) => {
      console.error('coach assessments: mobility read failed', error instanceof Error ? error.name : 'unknown');
      return { mobility_unavailable: true };
    });
    // TESTREC-1 (PR b): the imported tests' list and this athlete's results, coach side only. A failed
    // read leaves the rest standing and sets imported_unavailable, which the panel shows as such.
    const imported = await Promise.all([
      listImportedTests(principal.organizationId),
      listImportedTestResults(principal.organizationId, athleteId),
    ]).then(([tests, read]) => ({
      imported_tests: tests,
      imported_results: read.results,
      imported_results_truncated: read.truncated,
    }), (error: unknown) => {
      console.error('coach assessments: imported read failed', error instanceof Error ? error.name : 'unknown');
      return { imported_unavailable: true };
    });
    const wentBack = await wentBackRead;
    return NextResponse.json(
      {
        ok: true,
        ...catalog(),
        history: entries,
        history_truncated: truncated,
        ...wentBack,
        ...mobility,
        ...imported,
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...ASSESSMENT_ROLES]);

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object') throw new ValidationError('The request body must be JSON.');
    const athleteId = requireAthleteId(body.athlete_id);
    await assertActorCanAccessAthlete(principal, athleteId);

    // TESTPANELS-1: one press of save; optional, so every other caller saves as before.
    const requestKey = ['timed_test', 'mobility_readings', 'imported_test', 'jump'].includes(String(body.kind))
      ? parseOptionalRequestKey(body.request_key)
      : null;
    const today = gymDayIso();
    if (!today) throw new Error('Unable to resolve the gym date.');
    const writer = { organizationId: principal.organizationId, accountId: principal.accountId, role: principal.role };

    if (body.kind === 'mobility_readings' || body.kind === 'mobility_test_add' || body.kind === 'mobility_test_active') {
      await ensureMobilityStarterTests(principal.organizationId);
      if (body.kind === 'mobility_readings') {
        const recorded = await recordMobilityReadings(writer, {
          athleteId,
          protocolId: body.protocol_id,
          administeredOn: body.administered_on,
          method: body.method,
          unit: body.unit,
          readings: body.readings,
          requestKey,
          note: body.note,
          today,
        });
        return NextResponse.json({ ok: true, recorded }, { status: 201 });
      }
      const test = body.kind === 'mobility_test_add'
        ? await addMobilityTest(principal.organizationId, { name: body.name, how: body.how, equipment: body.equipment })
        : await setMobilityTestActive(principal.organizationId, body.protocol_id, body.active);
      return NextResponse.json({ ok: true, test }, { status: body.kind === 'mobility_test_add' ? 201 : 200 });
    }

    if (body.kind === 'skill_rating_pair_review') {
      await recordSkillRatingPairReview(writer, {
        athleteId,
        earlierAssessmentId: body.earlier_assessment_id,
        newerAssessmentId: body.newer_assessment_id,
        note: body.note,
      });
      return NextResponse.json({ ok: true }, { status: 201 });
    }

    // TESTREC-1 (PR b): one number for PP-T17, PP-T22 or PP-T29, behind the same gate. No ensure:
    // this writer never creates a protocol row, and refuses a test the gym has not loaded.
    if (body.kind === 'imported_test') {
      const recorded = await recordImportedTestResult(writer, {
        athleteId,
        protocolId: body.protocol_id,
        value: body.value,
        requestKey,
        administeredOn: body.administered_on,
        note: body.note,
        today,
      });
      return NextResponse.json({ ok: true, recorded: [recorded] }, { status: 201 });
    }

    await ensurePpbfAssessmentProtocols(principal.organizationId);

    if (body.kind === 'jump') {
      const entry = await recordJumpResult(writer, {
        athleteId,
        protocolId: body.protocol_id,
        valueCm: body.value_cm,
        requestKey,
        administeredOn: body.administered_on,
        note: body.note,
        today,
      });
      return NextResponse.json({ ok: true, recorded: [entry] }, { status: 201 });
    }
    if (body.kind === 'timed_test') {
      const entries = await recordTimedTestResult(writer, {
        athleteId,
        protocolId: body.protocol_id,
        method: body.method,
        times: body.times,
        requestKey,
        administeredOn: body.administered_on,
        note: body.note,
        today,
      });
      return NextResponse.json({ ok: true, recorded: entries }, { status: 201 });
    }
    if (body.kind === 'skill_ratings') {
      const entries = await recordSkillRatings(writer, {
        athleteId,
        ratings: body.ratings,
        administeredOn: body.administered_on,
        note: body.note,
        today,
      });
      return NextResponse.json({ ok: true, recorded: entries }, { status: 201 });
    }
    throw new ValidationError(
      "kind must be 'jump', 'timed_test', 'skill_ratings', 'skill_rating_pair_review', 'mobility_readings', 'mobility_test_add', 'mobility_test_active' or 'imported_test'.",
      'ASSESSMENT_KIND_INVALID',
    );
  } catch (error) {
    return jsonError(error);
  }
}
