import { NextResponse, type NextRequest } from 'next/server';
import type { PoolClient } from 'pg';

import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { createProgressionGap, getAthleteGaps } from '@/src/server/pilot/progression';
import { withTransaction } from '@/src/server/pilot/db';
import { requirePrincipal, requireRole, jsonError } from '@/src/server/pilot/http';
import {
  familyGapDescription,
  getFamilyGapReaders,
  readAthleteDobForFamilyWording,
  readSuggestionInputs,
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

    const create = (client?: PoolClient) => createProgressionGap({
      organizationId: principal.organizationId,
      athleteId: body.athlete_id!,
      coachAccountId: principal.accountId,
      gapType: body.gap_type!,
      gapDescription: body.gap_description!,
      severity: body.severity || 'medium',
      detectedFrom: body.detected_from || 'manual_observation',
      detectedFromId: body.detected_from_id,
      detectionData: body.detection_data,
    }, client);

    // D7: confirming a suggestion is re-checked against the records as they are
    // now, under a lock so two confirms at once cannot both file it. The lock is
    // per athlete because rules silence each other across gap types. A gap the
    // coach files by hand is never checked, locked or blocked.
    // The rule inputs are read first, through the pool: inside the transaction
    // only its one connection is used, so confirms cannot starve the pool.
    const inputs = body.detected_from?.startsWith('deterministic_rule:')
      ? await readSuggestionInputs(principal.organizationId, [body.athlete_id])
      : null;
    const gap = inputs
      ? await withTransaction(async (client) => {
        await client.query(
          `select pg_advisory_xact_lock(hashtextextended('pilot.progression_gap_confirm|' || $1 || '|' || $2, 0))`,
          [principal.organizationId, body.athlete_id],
        );
        await assertSuggestionStillConfirmable({
          organizationId: principal.organizationId,
          athleteId: body.athlete_id!,
          detectedFrom: body.detected_from!,
          gapType: body.gap_type!,
          gapDescription: body.gap_description!,
          detectionData: body.detection_data,
          inputs,
        }, client);
        return create(client);
      })
      : await create();

    return NextResponse.json(gap, { status: 201 });
  } catch (error) {
    return jsonError(error);
  }
}
