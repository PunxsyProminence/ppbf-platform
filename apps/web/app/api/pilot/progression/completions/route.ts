import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import {
  completionOnCancelledWork,
  recordCompletion,
  verifyCompletion,
  getAssignmentCompletions,
  getCompletionById,
  getDrillAssignmentById,
  guardianMayMarkDone,
  guardianMayNotMarkDone,
  readsFullCompletions,
  toFamilyCompletion,
} from '@/src/server/pilot/progression';
import { ConflictError, ForbiddenError, PilotError, ValidationError } from '@/src/server/pilot/errors';
import { hiddenNotFound, requirePrincipal, requireRole, jsonError } from '@/src/server/pilot/http';
import { MEDICAL_RESTRICTION_REFUSAL_CODE, medicalRestrictionNote } from '@/src/server/pilot/medicalRestrictions';

export const runtime = 'nodejs';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A coach's own training is checked by someone else (WATCHED-1, Overwatch GO on
// #2687). Refused before any read or write, on both verify paths. Only a
// request that asks to verify or dispute is looked at; a plain athlete log is
// not.
const SELF_VERIFY_REFUSAL = 'Another coach needs to verify your own training.';
function refuseSelfVerify(principal: PilotPrincipal, athleteId: string | undefined): void {
  if (principal.athleteId && athleteId === principal.athleteId) {
    throw new ForbiddenError(SELF_VERIFY_REFUSAL, 'SELF_VERIFY_REFUSED');
  }
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['coach', 'admin', 'organization_admin', 'athlete', 'parent']);

    const assignmentId = request.nextUrl.searchParams.get('assignment_id');

    if (!assignmentId) {
      throw new Error('Missing assignment_id');
    }

    const assignment = await getDrillAssignmentById(principal.organizationId, assignmentId);

    // "Doesn't exist" and "exists but forbidden" collapse to the same
    // response so a caller can't use this endpoint to enumerate assignment
    // IDs belonging to athletes they can't access.
    if (!assignment) {
      return hiddenNotFound();
    }

    try {
      await assertActorCanAccessAthlete(principal, assignment.athlete_id);
    } catch {
      return hiddenNotFound();
    }

    const completions = await getAssignmentCompletions(principal.organizationId, assignmentId);

    // A guardian -- anyone not named in readsFullCompletions -- is sent each
    // entry without its free-text notes (a coach may have written them); the
    // athlete and staff keep the row.
    if (!readsFullCompletions(principal.role)) {
      return NextResponse.json({ items: completions.map(toFamilyCompletion) });
    }
    return NextResponse.json({ items: completions });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    // 'parent' is admitted for one thing only: marking recovery or life-skill
    // homework done (lane REC-1, CAP-L-008, Overwatch GO on PR #2485; lane
    // LIFE-1, CAP-L-009, Overwatch GO on PR #2487). That branch is the
    // first thing below and it returns; a guardian never reaches the athlete's
    // or the coach's paths.
    requireRole(principal, ['athlete', 'coach', 'admin', 'organization_admin', 'parent']);

    const body = (await request.json()) as {
      assignment_id?: string;
      athlete_id?: string;
      completion_id?: string;
      reps_completed?: number;
      notes?: string;
      verify?: boolean;
      verified?: boolean;
      completion_key?: string;
    };

    if (principal.role === 'parent') {
      return await guardianMarksDone(principal, body);
    }

    // Coach/admin verifying an existing athlete-logged completion. No new
    // completion row is written; only the verification_status flips.
    if (body.completion_id && body.verify !== undefined) {
      requireRole(principal, ['coach', 'admin', 'organization_admin']);

      if (!body.athlete_id) {
        throw new Error('Missing athlete_id');
      }
      refuseSelfVerify(principal, body.athlete_id);

      await assertActorCanAccessAthlete(principal, body.athlete_id);

      // Ownership is checked BEFORE the flip. The previous order updated first
      // and then 404'd on the mismatch, which hid the response but left the
      // verification_status changed -- a coach could flip a completion for an
      // athlete in the same organization but off their roster.
      const completion = await getCompletionById(principal.organizationId, body.completion_id);
      if (!completion || completion.athlete_id !== body.athlete_id) {
        return hiddenNotFound();
      }

      const updated = await verifyCompletion(
        body.completion_id,
        principal.accountId,
        body.verified !== false,
        principal.organizationId,
      );
      if (!updated) {
        return hiddenNotFound();
      }

      return NextResponse.json(updated);
    }

    if (!body.assignment_id || !body.athlete_id) {
      throw new Error('Missing assignment_id or athlete_id');
    }

    // TRAIN-3 (22C-F11): one client-made id per intended save. Absent keeps
    // today's behaviour; present must be a UUID.
    let completionKey: string | undefined;
    if (body.completion_key !== undefined) {
      if (typeof body.completion_key !== 'string' || !UUID_PATTERN.test(body.completion_key)) {
        throw new ValidationError('completion_key must be a UUID.');
      }
      completionKey = body.completion_key.toLowerCase();
    }

    if (body.verify && principal.role !== 'athlete') refuseSelfVerify(principal, body.athlete_id);
    await assertActorCanAccessAthlete(principal, body.athlete_id);

    const assignment = await getDrillAssignmentById(principal.organizationId, body.assignment_id);
    if (!assignment || assignment.athlete_id !== body.athlete_id) {
      return NextResponse.json({ error: 'Assignment does not belong to the specified athlete' }, { status: 400 });
    }

    // NO NEW LOGS ON CANCELLED WORK (A-FIN-06, owner decision 2026-09-22).
    // Refused here, from the read just made and before any write, so the
    // athlete gets a sentence rather than a silent log against work nobody
    // expects any more. recordCompletion re-checks under a row lock, which is
    // what closes the gap between this read and its insert. Verifying or
    // disputing a completion that already exists is the branch above and is
    // deliberately untouched: those logs are the work's history.
    // A repeat of a save that already landed is answered by recordCompletion
    // from the stored row, so a keyed request is left to it: it refuses a NEW
    // log on cancelled work itself, under the row lock.
    if (assignment.status === 'cancelled' && !completionKey) {
      throw completionOnCancelledWork();
    }

    // USA Boxing medical restriction (P22b, Q8). Read before the write so a
    // failed read writes nothing; recordCompletion refuses sparring-level work
    // itself. Work below sparring logs and carries the note.
    const restrictionNote = await medicalRestrictionNote({
      organizationId: principal.organizationId,
      athleteId: body.athlete_id,
    });
    const withNote = <T extends object>(row: T) =>
      (restrictionNote ? { ...row, medical_restriction_note: restrictionNote } : row);

    // Record the completion (also recomputes assignment percentage/status).
    const completion = await recordCompletion({
      organizationId: principal.organizationId,
      assignmentId: body.assignment_id,
      athleteId: body.athlete_id,
      repsCompleted: body.reps_completed,
      notes: body.notes,
      completionKey,
    });

    // If verification requested on the same write (coach only). assertActorCanAccessAthlete
    // above already confirmed this coach is assigned to body.athlete_id.
    // The response is the row as it stands after verification, not the
    // pending row the insert returned (CX-4). The completion was inserted a
    // moment ago in this organization, so an update that matches nothing is
    // a real fault, not a not-found to hide.
    if (body.verify && (principal.role === 'coach' || principal.role === 'admin' || principal.role === 'organization_admin')) {
      const verified = await verifyCompletion(
        completion.completion_id,
        principal.accountId,
        body.verified || false,
        principal.organizationId,
      );
      if (!verified) {
        throw new Error('Completion was recorded but its verification could not be written');
      }
      return NextResponse.json(withNote(verified), { status: 201 });
    }

    return NextResponse.json(withNote(completion), { status: 201 });
  } catch (error) {
    return jsonError(error);
  }
}

/* A LINKED GUARDIAN MARKS RECOVERY OR LIFE-SKILL HOMEWORK DONE.

   - Which work: open (assigned or in progress) recovery or life-skill work.
   - Who: a guardian linked to this child. assertActorCanAccessAthlete is the
     same check the family's read of the assignments makes, so a guardian of
     another family, of another gym's child, or whose link went dormant at 18
     is refused before anything is read about the work.
   - What: recovery or life-skill work only (guardianMayMarkDone). Every other assignment
     stays read-only for a guardian (WO-PH-03, Q1 = B).
   - How much: the tick and nothing else. Reps, notes and verification are the
     athlete's and the coach's, so a request carrying any of them is refused,
     not silently trimmed.
   - The entry is 'pending' until a coach checks it, exactly like an
     athlete's log, and the answer is the family projection: no notes.
   - A restriction refusal from the writer reaches a guardian as a plain
     "not saved" sentence; the coach sees the restriction where they always do. */
async function guardianMarksDone(
  principal: PilotPrincipal,
  body: {
    assignment_id?: string;
    athlete_id?: string;
    completion_id?: string;
    reps_completed?: number;
    notes?: string;
    verify?: boolean;
    verified?: boolean;
  },
) {
  const offered = (['completion_id', 'reps_completed', 'notes', 'verify', 'verified'] as const)
    .filter((field) => body[field] !== undefined && body[field] !== null);
  if (offered.length > 0) {
    throw new ValidationError(
      `A parent or guardian marks recovery or life-skill homework done and nothing more: ${offered.join(', ')} not accepted.`,
      'GUARDIAN_TICK_ONLY',
    );
  }
  if (typeof body.assignment_id !== 'string' || typeof body.athlete_id !== 'string') {
    throw new Error('Missing assignment_id or athlete_id');
  }

  await assertActorCanAccessAthlete(principal, body.athlete_id);

  const assignment = await getDrillAssignmentById(principal.organizationId, body.assignment_id);
  if (!assignment || assignment.athlete_id !== body.athlete_id) {
    return hiddenNotFound();
  }
  if (assignment.status === 'cancelled') {
    throw completionOnCancelledWork();
  }
  // Only open work, as the screen draws the button only on open work. The
  // athlete's own path is unchanged.
  if (assignment.status !== 'assigned' && assignment.status !== 'in_progress') {
    throw new ConflictError('This homework is already closed, so it cannot be marked done again.', 'GUARDIAN_TICK_CLOSED_WORK');
  }
  if (!guardianMayMarkDone(assignment)) {
    throw guardianMayNotMarkDone();
  }

  try {
    const completion = await recordCompletion({
      organizationId: principal.organizationId,
      assignmentId: body.assignment_id,
      athleteId: body.athlete_id,
    });
    return NextResponse.json(toFamilyCompletion(completion), { status: 201 });
  } catch (error) {
    if (error instanceof PilotError && error.code === MEDICAL_RESTRICTION_REFUSAL_CODE) {
      throw new ForbiddenError('Not saved: this one cannot be marked done today. Ask the coach.', 'GUARDIAN_TICK_NOT_SAVED');
    }
    throw error;
  }
}
