import { NextResponse, type NextRequest } from 'next/server';

// The aliasing requireRole, on its own line: coachingContentAccess.test.ts
// holds every registered route to exactly this import.
import { requireRole } from '@/src/server/pilot/access';
import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { notesForAssignedWork } from '@/src/server/pilot/appNotes';
import { ValidationError } from '@/src/server/pilot/errors';
import { hiddenNotFound, jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { drillIsAtSparringLevel, isGatedContactLevel, medicalRestrictionNote } from '@/src/server/pilot/medicalRestrictions';
import { readStaffHoldWarning } from '@/src/server/pilot/trainingHolds';
import { issueWorkoutTemplateWithLevels } from '@/src/server/pilot/workoutTemplates';

export const runtime = 'nodejs';

// A coach issues a saved workout template to ONE athlete in one action
// (OD-2026-10-07-012 ruling 2). Every step becomes an assignment, and a
// reference drill the gym has not adopted is adopted in the same transaction.
// A step that cannot be assigned as it stands refuses the whole issue and is
// named. A draft no coach of this gym has floor-tested does NOT refuse it
// (Jason, 2026-10-11: "B", issue #1473): it is assigned and named in
// `untested_drills`.
// The rules and the transaction are issueWorkoutTemplate's; this file is the
// gates and the answer.
//
// WHY POST-ONLY AND ITS OWN FILE. workout-templates/route.ts is the read of a
// content class under the coaching-content reader policy, and the gate sweep in
// coachingContentAccess.test.ts asserts it applies that policy and nothing
// else. This is a write with a narrower gate, so it is registered there as an
// author-only route, like drills/promote.

// The three roles that may assign a drill (progression/assignments) and the
// same three that may adopt one (drills/promote DRILL_AUTHOR_ROLES): issuing a
// template does both. platform_owner reads templates under the reader policy
// and is refused here, as it is for both of those writes.
const DRILL_AUTHOR_ROLES = ['coach', 'organization_admin', 'admin'] as const;

function requireText(raw: unknown, field: string): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error(`Missing ${field}`);
  }
  return raw.trim();
}

// A REQUEST KEY (optional). The coach's screen makes one random id for a press
// of Issue and sends the same one again when that press got no answer. A key
// that already names an issue of this template to this athlete is a repeat:
// nothing is written and the first issue is answered, with 200 rather than
// 201 so "this request created it" is never said twice. The limits are at
// least as strict as the column's own check (not blank, at most 200
// characters), so nothing accepted here is refused by the database; a NUL,
// which PostgreSQL cannot store in text, is refused here too. The key is used
// as sent, never trimmed. A request that sends no key is issued exactly as
// before.
const REQUEST_KEY_MAX = 200;
const NUL = String.fromCharCode(0);

function readRequestKey(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string' || raw.trim() === '' || raw.length > REQUEST_KEY_MAX || raw.includes(NUL)) {
    throw new ValidationError(`request_key must be text of 1 to ${REQUEST_KEY_MAX} characters`);
  }
  return raw;
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...DRILL_AUTHOR_ROLES]);

    // A body that is not a JSON object (unparseable, null, a bare string) names
    // nothing, and is answered as the missing field it amounts to.
    const parsed: unknown = await request.json().catch(() => null);
    const body = (parsed !== null && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>;
    const templateId = requireText(body.template_id, 'template_id');
    const athleteId = requireText(body.athlete_id, 'athlete_id');
    const requestKey = readRequestKey(body.request_key);

    // REACH, before anything about the template is read. "No such athlete" and
    // "an athlete this coach cannot reach" collapse to the same 404 (the
    // coach-cards rule), so this route cannot be used to probe which athlete
    // ids are real.
    try {
      await assertActorCanAccessAthlete(principal, athleteId);
    } catch {
      return hiddenNotFound();
    }

    // USA Boxing medical restriction (lane P22b, Q8). Read after the reach
    // check and before the write, so a failed read writes nothing;
    // recordWorkoutIssue refuses a workout with a sparring step itself. A
    // workout below sparring is issued and carries the note.
    const restrictionNote = await medicalRestrictionNote({ organizationId: principal.organizationId, athleteId });

    // The organization is the session's, never the body's.
    // With the stored contact level of each step it wrote, for the notes below.
    const { result, stepLevels, scaleLevels } = await issueWorkoutTemplateWithLevels({
      organizationId: principal.organizationId,
      templateId,
      athleteId,
      actorAccountId: principal.accountId,
      actorRole: principal.role,
      requestKey,
    });

    // Another gym's template id reads exactly like one that does not exist.
    if (result.outcome === 'not_found') {
      return hiddenNotFound();
    }

    if (result.outcome === 'refused') {
      return NextResponse.json(
        { error: result.message, code: 'WORKOUT_TEMPLATE_ISSUE_REFUSED', drills: result.drills },
        { status: 409 },
      );
    }

    // OD-2026-10-06-024 ruling 1 ("Warn only, both places"): an active training
    // hold does NOT stop the issue. Read AFTER the transaction committed and
    // never able to fail it (readStaffHoldWarning does not throw); the key is
    // absent when the athlete is not held, exactly as on progression/assignments.
    const holdWarning = await readStaffHoldWarning(principal.role, principal.organizationId, athleteId);

    // A repeat of a request that already issued this workout. Nothing was
    // written this time, so nothing is reported as created; the hold note is
    // said again because the first answer may never have arrived. For the
    // same reason the P14 notes (lane BB2-FU, FU-6) say they could not be
    // checked: the first answer carried them and recorded them as shown, and
    // nothing is shown or recorded again here. Unknown is never none.
    if (result.outcome === 'already_issued') {
      return NextResponse.json({
        ok: true,
        already_issued: true,
        organization_id: principal.organizationId,
        athlete_id: athleteId,
        issue_id: result.issue_id,
        template: result.template,
        step_count: result.step_count,
        ...(holdWarning ? { hold_warning: holdWarning } : {}),
        app_notes: null,
      });
    }

    // Backbone P14 notes (lane BB2-FU, FU-6; plan PR #2379 Q2 A), after the
    // save, on a new issue only (a repeat wrote nothing; above). At sparring level as
    // P22 gates a workout: a step stored at controlled or open sparring
    // (recordWorkoutIssue), or a step's drill, or the level the step has it
    // at (14b-1), at that level (issueCoachCard).
    // A step's stored level is its template item's (issueWorkoutTemplate copies
    // item.contact_level), from the version just issued: the items the issue
    // itself read, not read again (lane TPLSPEED-1 PR b). An issued step whose
    // level is not there is unknown, never "below sparring". One showing per
    // note, recorded under the issue.
    const organizationId = principal.organizationId;
    const appNotes = await notesForAssignedWork({
      organizationId,
      shownToAccountId: principal.accountId,
      kind: 'workout_issue',
      members: [{ athleteId, sourceId: result.issue_id }],
      isSparringLevel: async () => {
        for (const step of result.steps) {
          const level = stepLevels?.get(step.item_id);
          if (level === undefined) throw new Error('APP_NOTES_ISSUED_STEP_NOT_READ');
          if (isGatedContactLevel(level)) return true;
        }
        for (const step of result.steps) {
          const drillId = step.assignment.drill_id;
          if (drillId && (await drillIsAtSparringLevel(organizationId, drillId, undefined, scaleLevels?.get(step.item_id) ?? null))) return true;
        }
        return false;
      },
    }).catch(() => null);

    return NextResponse.json(
      {
        ok: true,
        organization_id: principal.organizationId,
        athlete_id: athleteId,
        // The issued workout: the row that holds each step's block, order,
        // scale level, contact level and coach note beside its assignment.
        issue_id: result.issue_id,
        template: result.template,
        // What was created: one assignment per step, in one workout. A drill
        // the gym already ran and moved to the newer version a step names is
        // counted as updated, never as adopted (OD-2026-10-08-008 D1).
        created: {
          assignments: result.steps.length,
          adopted_drills: result.adopted.length,
          updated_drills: result.updated.length,
        },
        steps: result.steps,
        adopted_drills: result.adopted,
        updated_drills: result.updated,
        // Drills in this workout no coach of this gym has floor-tested, named
        // so the coach can see it; they were assigned all the same.
        untested_drills: result.untested,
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
