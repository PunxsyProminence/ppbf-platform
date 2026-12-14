import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { notesForAssignedWork } from '@/src/server/pilot/appNotes';
import {
  issueCoachCard,
  issueCoachCardToProgram,
  listCoachCards,
  type CoachCardRow,
} from '@/src/server/pilot/coachCards';
import { DRILL_DIFFICULTIES, getDrill, isDrillDifficulty } from '@/src/server/pilot/drills';
import { ValidationError } from '@/src/server/pilot/errors';
import { hiddenNotFound, jsonError, requirePrincipal, requireRole } from '@/src/server/pilot/http';
import { drillIsAtSparringLevel, medicalRestrictionNote } from '@/src/server/pilot/medicalRestrictions';
import { requireAssignableDrillId } from '@/src/server/pilot/progression';
import { listIssuedWorkoutsForAssignments, type IssuedWorkoutStep } from '@/src/server/pilot/workoutIssues';

export const runtime = 'nodejs';

/**
 * True when a legacy identity field actually says something. Absent, null and
 * empty-or-whitespace strings are silence and pass; anything else -- including
 * a non-string -- is an attempt to supply card wording and is refused.
 */
function carriesText(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  return true;
}

// Coach Cards: a coach issues work straight onto the assignment spine --
// to one athlete (individual card) or to a program's active members (group
// card). The organization is ALWAYS the principal's own; nothing in the
// body can name another gym.

interface CardBody {
  athlete_id?: string;
  program_id?: string;
  title?: unknown;
  description?: unknown;
  drill_id?: unknown;
  drill_difficulty?: string;
  rep_count?: number;
  duration_minutes?: number;
  frequency_per_week?: number;
  due_date?: string;
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['coach', 'admin', 'organization_admin']);

    const body = (await request.json()) as CardBody;

    const athleteId = body.athlete_id?.trim() || null;
    const programId = body.program_id?.trim() || null;
    // Exactly one target. Both is ambiguous (which set of athletes did the
    // coach mean?), neither is no card at all -- refused before any read.
    if ((athleteId === null) === (programId === null)) {
      throw new ValidationError('Provide exactly one of athlete_id or program_id.');
    }

    // W-D3, OD-2026-09-18-001 -- the same rule as the assignments route, for
    // both targets. A card is anchored to an active operational drill in this
    // gym, and its wording is snapshotted from that drill by the writer; a card
    // can no longer be typed out.
    const drillId = requireAssignableDrillId(body.drill_id);

    // The stale-client rule, verbatim from the assignments route: a request
    // still carrying a typed title or description is refused rather than
    // silently discarded, because discarding would answer 201 while throwing
    // away what the coach wrote. Absent or empty fields are tolerated.
    if (carriesText(body.title) || carriesText(body.description)) {
      throw new ValidationError(
        'title and description are no longer accepted: a Coach Card takes its wording from the drill.',
        'DRILL_TEXT_NOT_ACCEPTED',
      );
    }

    if (body.drill_difficulty !== undefined && !isDrillDifficulty(body.drill_difficulty)) {
      throw new ValidationError(`Unsupported drill_difficulty: one of ${DRILL_DIFFICULTIES.join(', ')}`);
    }

    // Another gym's drill_id must read as absent rather than as a drill the
    // caller may not touch, and a reference-library id is absent too, because
    // getDrill reads pilot.drills only. A retired drill is not silently revived.
    // Both writers re-check all of this inside the write itself.
    const drill = await getDrill(principal.organizationId, drillId);
    if (!drill) {
      return hiddenNotFound();
    }
    if (!drill.active) {
      throw new ValidationError('Unsupported drill_id: that drill is retired');
    }

    const content = {
      drillId,
      // The one piece of drill wording a coach may still set: an explicit
      // difficulty overrides the drill's own, exactly as before.
      drillDifficulty: body.drill_difficulty,
      repCount: body.rep_count,
      durationMinutes: body.duration_minutes,
      frequencyPerWeek: body.frequency_per_week,
      dueDate: body.due_date,
    };

    if (athleteId) {
      // "Doesn't exist" and "exists but off this coach's roster" collapse to
      // the same 404, so this endpoint cannot be used to probe which athlete
      // ids are real.
      try {
        await assertActorCanAccessAthlete(principal, athleteId);
      } catch {
        return hiddenNotFound();
      }

      // USA Boxing medical restriction (P22b, Q8). Read before the write so a
      // failed read writes nothing; issueCoachCard refuses a sparring-level
      // drill itself. A card below sparring is issued and carries the note.
      const restrictionNote = await medicalRestrictionNote({
        organizationId: principal.organizationId,
        athleteId,
      });
      const card = await issueCoachCard({
        organizationId: principal.organizationId,
        athleteId,
        assignedByAccountId: principal.accountId,
        ...content,
      });
      // Backbone P14 notes (lane BB2-FU, FU-6; plan PR #2379 Q2 A), after the
      // save: a sparring-level card shows the coach the member's notes. They
      // inform and never block. Below sparring there are none and the answer
      // is as it was.
      const appNotes = await notesForAssignedWork({
        organizationId: principal.organizationId,
        shownToAccountId: principal.accountId,
        kind: 'drill_assignment',
        members: [{ athleteId, sourceId: card.assignment_id }],
        isSparringLevel: () => drillIsAtSparringLevel(principal.organizationId, drillId),
      }).catch(() => null);
      return NextResponse.json(
        {
          ...card,
          ...(restrictionNote ? { medical_restriction_note: restrictionNote } : {}),
          ...(appNotes !== undefined ? { app_notes: appNotes } : {}),
        },
        { status: 201 },
      );
    }

    // Group card. Per-member authorization happens inside the module via
    // accessibleAthleteIds; a cross-org program_id resolves to null and is
    // cloaked exactly like an unknown one.
    const result = await issueCoachCardToProgram({
      actor: principal,
      programId: programId as string,
      ...content,
    });
    if (!result) {
      return hiddenNotFound();
    }

    // The P14 notes for each member the card reached (FU-6), each recorded
    // under that member's own assignment; the report's `issued` names them.
    const appNotes = await notesForAssignedWork({
      organizationId: principal.organizationId,
      shownToAccountId: principal.accountId,
      kind: 'drill_assignment',
      members: result.issued.map((card) => ({ athleteId: card.athlete_id, sourceId: card.assignment_id })),
      isSparringLevel: () => drillIsAtSparringLevel(principal.organizationId, drillId),
    }).catch(() => null);

    // The issued/skipped split is the report the UI shows verbatim -- a
    // group card that reached 9 of 11 members must say so, not imply 11.
    return NextResponse.json(appNotes !== undefined ? { ...result, app_notes: appNotes } : result, { status: 201 });
  } catch (error) {
    return jsonError(error);
  }
}

/** One issuance as the GET response groups it: a group card's rows together, an individual card alone. */
interface IssuanceGroup {
  issuance_id: string | null;
  assigned_at: string;
  cards: CoachCardRow[];
}

/**
 * An issued workout template as the coach's list receives it beside `items`
 * (lane P7c): which cards are its steps, and what the template says beside
 * each. The steps are those of the cards this read returned, in the coach's
 * order.
 */
interface CardWorkout {
  issue_id: string;
  template_name: string;
  template_version: number;
  issued_at: string;
  steps: IssuedWorkoutStep[];
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['coach', 'admin', 'organization_admin']);

    // A coach reads the cards they issued; an admin reads every card in the
    // organization. Both reads are inside principal.organizationId only.
    const rows = await listCoachCards(principal);

    // Group by issuance: rows sharing an issuance_id were one act of
    // issuing; an individual card (issuance_id null) stands alone. Insertion
    // order follows the rows' assigned_at desc ordering, so groups list
    // newest first.
    const groups = new Map<string, IssuanceGroup>();
    for (const row of rows) {
      const key = row.issuance_id ?? `single:${row.assignment_id}`;
      const existing = groups.get(key);
      if (existing) {
        existing.cards.push(row);
      } else {
        groups.set(key, { issuance_id: row.issuance_id, assigned_at: row.assigned_at, cards: [row] });
      }
    }

    // THE WORKOUT'S SHAPE (lane P7c). `workouts` says which of the cards above
    // are steps of an issued workout template, in the coach's order, with each
    // step's block, scale level, contact level and note. It is asked ONLY about
    // the cards listCoachCards just returned, which is the access boundary
    // (current reach, re-checked on every read): the shape of a card this
    // reader cannot see is never asked for. `items` is exactly what it was, so
    // a screen that does not know `workouts` draws what it always drew. A
    // failure here fails the read rather than answering with the shape missing.
    const issued = await listIssuedWorkoutsForAssignments(
      principal.organizationId,
      rows.map((row) => row.assignment_id),
    );
    // Named key by key: the staff shape also carries the athlete and the
    // issuing account, which every card here already says.
    const workouts = issued.map((workout): CardWorkout => ({
      issue_id: workout.issue_id,
      template_name: workout.template_name,
      template_version: workout.template_version,
      issued_at: workout.issued_at,
      steps: workout.steps,
    }));

    return NextResponse.json({ items: Array.from(groups.values()), workouts });
  } catch (error) {
    return jsonError(error);
  }
}
