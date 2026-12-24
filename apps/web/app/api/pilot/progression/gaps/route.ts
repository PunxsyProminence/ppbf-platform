import { NextResponse, type NextRequest } from 'next/server';
import type { PoolClient } from 'pg';

import { gymDayIso } from '@/src/lib/gymTime';
import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { createProgressionGap, getAthleteGaps } from '@/src/server/pilot/progression';
import { withTransaction } from '@/src/server/pilot/db';
import { requirePrincipal, requireRole, jsonError } from '@/src/server/pilot/http';
import {
  familyGapDescription,
  getFamilyGapReaders,
  readAthleteDobForFamilyWording,
} from '@/src/server/pilot/progressionSuggestions';
import { assertSuggestionStillConfirmable } from '@/src/server/pilot/suggestionBoard';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['coach', 'admin', 'organization_admin', 'athlete', 'parent']);

    const athleteId = request.nextUrl.searchParams.get('athlete_id');
    const status = request.nextUrl.searchParams.get('status');

    if (!athleteId) {
      throw new Error('Missing athlete_id');
    }

    await assertActorCanAccessAthlete(principal, athleteId);

    const gaps = await getAthleteGaps(principal.organizationId, athleteId, status || undefined);
    // Athletes and parents read the family wording (Jason 2026-10-05; for an
    // under-18, plain numbers, OD-2026-11-17-004); staff read the stored text.
    // Detection fields never leave the server.
    const familyReader = principal.role === 'athlete' || principal.role === 'parent';
    const readers = familyReader
      ? await getFamilyGapReaders(
        principal.organizationId,
        athleteId,
        await readAthleteDobForFamilyWording(principal.organizationId, athleteId),
        gaps,
      )
      : null;
    const items = gaps.map(({ detected_from, detection_data, ...gap }, index) => ({
      ...gap,
      gap_description: readers
        ? familyGapDescription({ gap_description: gap.gap_description, detected_from, detection_data }, readers[index])
        : gap.gap_description,
    }));

    return NextResponse.json({ items });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['coach', 'admin', 'organization_admin']);

    const body = (await request.json()) as {
      athlete_id?: string;
      gap_type?: string;
      gap_description?: string;
      severity?: string;
      detected_from?: string;
      detected_from_id?: string;
      detection_data?: Record<string, unknown>;
    };

    if (!body.athlete_id || !body.gap_type || !body.gap_description) {
      throw new Error('Missing athlete_id, gap_type, or gap_description');
    }

    await assertActorCanAccessAthlete(principal, body.athlete_id);

    // evaluated_on is the server's to write (U5 design 7.2): a sent value is
    // dropped on every path, before the re-check compares the evidence.
    delete body.detection_data?.evaluated_on;

    const create = (client?: PoolClient, detectionData = body.detection_data) => createProgressionGap({
      organizationId: principal.organizationId,
      athleteId: body.athlete_id!,
      coachAccountId: principal.accountId,
      gapType: body.gap_type!,
      gapDescription: body.gap_description!,
      severity: body.severity || 'medium',
      detectedFrom: body.detected_from || 'manual_observation',
      detectedFromId: body.detected_from_id,
      detectionData,
    }, client);

    // D7: confirming a suggestion is re-checked against the records as they are
    // now, under a lock so two confirms at once cannot both file it. The lock is
    // per athlete because rules silence each other across gap types. A gap the
    // coach files by hand is never checked, locked or blocked.
    const suggested = body.detected_from?.startsWith('deterministic_rule:');
    const gap = suggested
      ? await withTransaction(async (client) => {
        await client.query(
          `select pg_advisory_xact_lock(hashtextextended('pilot.progression_gap_confirm|' || $1 || '|' || $2, 0))`,
          [principal.organizationId, body.athlete_id],
        );
        // The stamp is the gym day the evidence was read on. If midnight passed
        // during the re-check, its reads may span two days, so it runs again.
        let evaluatedOn: string;
        do {
          evaluatedOn = gymDayIso()!;
          await assertSuggestionStillConfirmable({
            organizationId: principal.organizationId,
            athleteId: body.athlete_id!,
            detectedFrom: body.detected_from!,
            gapType: body.gap_type!,
            gapDescription: body.gap_description!,
            detectionData: body.detection_data,
          }, client);
        } while (gymDayIso() !== evaluatedOn);
        return create(client, { ...body.detection_data, evaluated_on: evaluatedOn });
      })
      : await create();

    return NextResponse.json(gap, { status: 201 });
  } catch (error) {
    return jsonError(error);
  }
}
