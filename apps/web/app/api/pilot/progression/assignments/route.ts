import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { getCoachDisplayName } from '@/src/server/pilot/achievements';
import { notesForAssignedWork } from '@/src/server/pilot/appNotes';
import { readClosedCards } from '@/src/server/pilot/drillClosedCard';
import { DRILL_ASSIGNER_ROLES, DRILL_DIFFICULTIES, getDrill, isDrillDifficulty } from '@/src/server/pilot/drills';
import { ValidationError } from '@/src/server/pilot/errors';
import { drillIsAtSparringLevel, medicalRestrictionNote } from '@/src/server/pilot/medicalRestrictions';
import {
  assignDrill,
  getAthleteAssignments,
  getProgressionGapById,
  requireAssignableDrillId,
  toFamilyAssignments,
} from '@/src/server/pilot/progression';
import { hiddenNotFound, requirePrincipal, requireRole, jsonError } from '@/src/server/pilot/http';
import { readStaffHoldWarning } from '@/src/server/pilot/trainingHolds';
import { listIssuedWorkoutsForAssignments, toFamilyIssuedWorkouts } from '@/src/server/pilot/workoutIssues';

export const runtime = 'nodejs';

/**
 * True when a legacy identity field actually says something. Absent, null and
 * empty-or-whitespace strings are silence and pass; anything else -- including
 * a non-string -- is an attempt to supply drill wording and is refused.
 */
function carriesText(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  return true;
}

/**
 * What the athlete's closed workout cards show (RH-1): the stop rules, contact
 * level and sign-off of the drill each piece of open work opens, and the gym's
 * rules once. A read that fails never fails the list: the answer carries null,
 * and each card says its stop rules could not be read.
 */
async function closedCardsOrNull(organizationId: string, assignments: Parameters<typeof readClosedCards>[1]) {
  try {
    return await readClosedCards(organizationId, assignments);
  } catch (error) {
    console.error({ event: 'assignments-closed-cards-unreadable', error });
    return null;
  }
}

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

    const assignments = await getAthleteAssignments(principal.organizationId, athleteId, status || undefined);

    // WHO ASSIGNED IT (OD-2026-10-06-025 ruling 2). Staff get the row as it
    // is, account id included. Everyone else who passes the gates above -- the
    // athlete, a linked guardian, and any role later added to them -- gets the
    // family projection: the coach's display name and no account id. Staff are
    // the named case, so a widened gate fails toward the projection. Same
    // split as the SHADOW events feed (#1299) and drill-instruction.
    const isStaff = principal.role === 'coach' || principal.role === 'admin' || principal.role === 'organization_admin';

    // THE WORKOUT'S SHAPE (lane P7c). `workouts` says which of the items above
    // are steps of an issued workout template, and each step's block, order,
    // scale level, contact level and coach note. It is asked ONLY about the
    // assignments this read just returned, so it widens nobody's reach; items
    // is unchanged, and an assignment in no workout reads as it always has.
    // Sent to staff, to the athlete, and to a linked guardian, who reads what
    // their child reads and nothing more (the family projection below). The
    // step's coach note goes to staff only: the family projection sends it as
    // null (STEPNOTE-1, 31E-F1). The athlete and the guardian are the named
    // cases: a role added to this gate later gets none by default.
    const readWorkouts = () =>
      listIssuedWorkoutsForAssignments(
        principal.organizationId,
        assignments.map((assignment) => assignment.assignment_id),
      );

    if (isStaff) {
      return NextResponse.json({ items: assignments, workouts: await readWorkouts() });
    }

    // One name read per coach for the whole answer: the items and the
    // workouts name the same people.
    const names = new Map<string, Promise<string>>();
    const nameFor = (accountId: string) => {
      const known = names.get(accountId) ?? getCoachDisplayName(principal.organizationId, accountId);
      names.set(accountId, known);
      return known;
    };
    const items = await toFamilyAssignments(assignments, nameFor);
    if (principal.role !== 'athlete' && principal.role !== 'parent') {
      return NextResponse.json({ items });
    }
    const workouts = await toFamilyIssuedWorkouts(await readWorkouts(), nameFor);
    if (principal.role !== 'athlete') {
      // The guardian's answer is not changed by one field (RH-1): the closed
      // card's lines are read for the athlete only.
      return NextResponse.json({ items, workouts });
    }
    return NextResponse.json({ items, workouts, closed_cards: await closedCardsOrNull(principal.organizationId, assignments) });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...DRILL_ASSIGNER_ROLES]);

    const body = (await request.json()) as {
      gap_id?: string;
      athlete_id?: string;
      drill_id?: unknown;
      drill_name?: unknown;
      drill_description?: unknown;
      drill_difficulty?: string;
      rep_count?: number;
      duration_minutes?: number;
      frequency_per_week?: number;
      due_date?: string;
    };

    if (!body.gap_id || !body.athlete_id) {
      throw new Error('Missing required fields');
    }

    // W-D3, OD-2026-09-18-001. Every new assignment is anchored to an active
    // operational drill in this gym. There is no longer a typed-out
    // assignment: the drill IS the identity, and its wording is snapshotted
    // from pilot.drills by assignDrill. Checked as a real string rather than
    // with `?.trim()`, which threw a TypeError -- and so a 500 -- on a numeric
    // drill_id.
    const drillId = requireAssignableDrillId(body.drill_id);

    // THE STALE-CLIENT RULE. A request still carrying typed drill wording was
    // built for the old contract, where that text would have been stored. It
    // is refused rather than silently discarded: discarding it would report
    // success while throwing away exactly what the coach wrote, and a coach
    // cannot learn that their words went nowhere from a 201. An absent or empty
    // field says nothing and is tolerated.
    if (carriesText(body.drill_name) || carriesText(body.drill_description)) {
      throw new ValidationError(
        'drill_name and drill_description are no longer accepted: a new assignment takes its wording from the drill.',
        'DRILL_TEXT_NOT_ACCEPTED',
      );
    }

    // Checked here rather than left to the CHECK constraint, so an unknown
    // level is a 400 naming the vocabulary instead of a 500 from SQLSTATE 23514.
    if (body.drill_difficulty !== undefined && !isDrillDifficulty(body.drill_difficulty)) {
      throw new Error(`Unsupported drill_difficulty: one of ${DRILL_DIFFICULTIES.join(', ')}`);
    }

    await assertActorCanAccessAthlete(principal, body.athlete_id);

    // Reject a gap_id that belongs to another organization or to a
    // different athlete without revealing whether it exists at all.
    const gap = await getProgressionGapById(principal.organizationId, body.gap_id);
    if (!gap || gap.athlete_id !== body.athlete_id) {
      return hiddenNotFound();
    }

    // Same treatment for the drill: another gym's drill_id must read as absent
    // rather than as a drill the caller may not touch. getDrill reads
    // pilot.drills only, so a reference-library id is absent here too -- it is
    // not assignable, and it reads exactly like an id that does not exist.
    // assignDrill re-checks all of this inside its own write; this pre-check
    // exists to make the refusal legible, not to make the write safe.
    const drill = await getDrill(principal.organizationId, drillId);
    if (!drill) {
      return hiddenNotFound();
    }

    // A retired drill is one the gym has stopped teaching. Assignments that
    // already reference it keep it; a new one does not get to revive it
    // silently, and restoring the drill is the way to assign it again.
    if (!drill.active) {
      throw new Error('Unsupported drill_id: that drill is retired');
    }

    // USA Boxing medical restriction (P22b, Q8). Read before the write so a
    // failed read writes nothing; assignDrill refuses a sparring-level drill
    // itself. Work below sparring is assigned and carries the note.
    const restrictionNote = await medicalRestrictionNote({
      organizationId: principal.organizationId,
      athleteId: body.athlete_id,
    });

    const assignment = await assignDrill({
      organizationId: principal.organizationId,
      gapId: body.gap_id,
      athleteId: body.athlete_id,
      assignedByAccountId: principal.accountId,
      drillId,
      // The one piece of drill wording a coach may still set: an explicit
      // difficulty overrides the drill's own, exactly as before. Name and
      // description come from the drill, in the writer.
      drillDifficulty: body.drill_difficulty,
      repCount: body.rep_count,
      durationMinutes: body.duration_minutes,
      frequencyPerWeek: body.frequency_per_week,
      dueDate: body.due_date,
    });

    // OD-2026-10-06-024 ruling 1 ("Warn only, both places"): an active training
    // hold does NOT stop an assignment. The staff caller is told, in the answer
    // to the write that already succeeded, so the screen can show it beside the
    // action. Read AFTER the write and never able to fail it
    // (readStaffHoldWarning does not throw). The key is absent when the athlete
    // is not held, so an unheld athlete's answer is exactly what it was before.
    const holdWarning = await readStaffHoldWarning(principal.role, principal.organizationId, body.athlete_id);
    // Backbone P14 notes (lane BB2-FU, FU-6; plan PR #2379 Q2 A), after the
    // save: a sparring-level assignment shows the coach the member's notes.
    // They inform and never block; below sparring the answer is as it was.
    const appNotes = await notesForAssignedWork({
      organizationId: principal.organizationId,
      shownToAccountId: principal.accountId,
      kind: 'drill_assignment',
      members: [{ athleteId: body.athlete_id, sourceId: assignment.assignment_id }],
      isSparringLevel: () => drillIsAtSparringLevel(principal.organizationId, drillId),
    }).catch(() => null);
    return NextResponse.json(
      {
        ...assignment,
        ...(holdWarning ? { hold_warning: holdWarning } : {}),
        ...(restrictionNote ? { medical_restriction_note: restrictionNote } : {}),
        ...(appNotes !== undefined ? { app_notes: appNotes } : {}),
      },
      { status: 201 },
    );
  } catch (error) {
    return jsonError(error);
  }
}
