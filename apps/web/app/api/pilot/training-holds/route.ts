import { NextResponse, type NextRequest } from 'next/server';

import { isMinor } from '@/src/lib/minorAge';
import {
  assertAthleteBelongsToOrganization,
  assertCoachReachesAthlete,
  isOrganizationAdminRole,
} from '@/src/server/pilot/access';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { queryOne, sanitizedSqlState } from '@/src/server/pilot/db';
import { ValidationError } from '@/src/server/pilot/errors';
import { guardianAthleteIds } from '@/src/server/pilot/guardianAccess';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { familyHoldPlacerName } from '@/src/server/pilot/videoFamilyView';
import {
  OPERATIONAL_TRAINING_HOLD_SCOPES,
  TRAINING_HOLD_REASON_CATEGORIES,
  getActiveTrainingHold,
  getTrainingHoldById,
  liftTrainingHold,
  listTrainingHolds,
  placeTrainingHold,
  type TrainingHoldReasonCategory,
  type TrainingHoldRow,
  type TrainingHoldScope,
  type TrainingHoldStatus,
} from '@/src/server/pilot/trainingHolds';

export const runtime = 'nodejs';

const TEXT_FIELD_MAX = 2000;

/**
 * Training holds (capability #82).
 *
 * Authority: a coach, like an organization admin, may place and lift holds for
 * any athlete of their own gym (Jason, 2026-10-12: "lets make it coaches to
 * whole gym", issue #1480; this widens the 2026-08-06 "own athletes" rule). Athletes and their guardians read their
 * OWN hold in an athlete-safe projection -- explanation, lift condition,
 * scope, and now who placed it -- never reason_text, which is staff-facing
 * detail. Board and platform_owner get nothing here: a hold names one
 * child, and both roles are aggregate-only by doctrine.
 *
 * Owner decision, 2026-08-19: the placer's name IS included in the
 * athlete-safe projection (previously withheld -- see git history) so an
 * athlete or guardian reading a hold has a real point of contact to ask
 * about it, not just an unattributed note. Resolved through the same
 * getSubjectIdentity() every other staff-facing-name lookup in the app
 * uses -- since #1558 item three, the family name reader (familyHoldPlacerName),
 * because the staff name falls back to the account id when the login email
 * gives no name.
 */

interface AthleteFacingHold {
  scope: TrainingHoldScope;
  athlete_explanation: string;
  lift_condition_text: string;
  placed_at: string;
  expires_at: string | null;
  placed_by_name: string;
}

async function athleteFacing(organizationId: string, hold: TrainingHoldRow): Promise<AthleteFacingHold> {
  return {
    scope: hold.scope,
    athlete_explanation: hold.athlete_explanation,
    lift_condition_text: hold.lift_condition_text,
    placed_at: hold.placed_at,
    expires_at: hold.expires_at,
    // A placer who resolves to nobody (a login deleted since, or unknown) is
    // named by the existing phrase, never by the account id: a staff id is
    // often the login email (OD-2026-10-06 Q6: a display name, never the id).
    // Named by the family name reader (#1558 item three; OD-2026-10-06-025
    // ruling 2): the staff name getSubjectIdentity gives staff screens falls
    // back to the account id, or keeps the login's digits ("Mike1987"), and
    // either is most of a login email. A deleted placer is the floor phrase.
    // By the placer's role (Codex on #1592): an organization admin is not
    // "Coach" to the family; see familyHoldPlacerName.
    placed_by_name: await familyHoldPlacerName(organizationId, hold.placed_by_account_id, hold.placed_by_role),
  };
}

/**
 * A past hold as the adult athlete may read it (RETURN-1, 25E-F5; Overwatch
 * ruling in the lane brief, Q2 A on #2664): what stopped, the sentence written
 * for the athlete, the path back, when it began, and how and when it ended --
 * the same athlete-safe set the coach's past-holds list renders
 * (PastTrainingHolds.tsx). Never reason_text, reason_category, lift_note, who
 * placed or lifted it, or any id. An allowlist, never a spread of the row.
 */
interface OwnPastHold {
  scope: TrainingHoldScope;
  athlete_explanation: string;
  lift_condition_text: string;
  placed_at: string;
  status: 'lifted' | 'expired';
  ended_at: string | null;
}

function ownPastHold(hold: TrainingHoldRow): OwnPastHold {
  const status = hold.status === 'lifted' ? 'lifted' : 'expired';
  return {
    scope: hold.scope,
    athlete_explanation: hold.athlete_explanation,
    lift_condition_text: hold.lift_condition_text,
    placed_at: hold.placed_at,
    status,
    ended_at: status === 'lifted' ? hold.lifted_at : hold.expires_at,
  };
}

/** True only for a live athlete row in this gym whose stored date of birth says 18 or over today (isMinor; unknown is a minor). */
async function isAdultHere(organizationId: string, athleteId: string): Promise<boolean> {
  const row = await queryOne<{ dob: string | null }>(
    `select to_char(dob, 'YYYY-MM-DD') as dob
       from pilot.athletes
      where organization_id = $1 and athlete_id = $2 and deleted_at is null`,
    [organizationId, athleteId],
  );
  return row !== null && row !== undefined && !isMinor(row.dob, new Date());
}

function isStaff(role: string): boolean {
  return role === 'coach' || isOrganizationAdminRole(role as never);
}

/**
 * The hold row (and its same-transaction escalation) is the durable
 * record of a safety action -- placeTrainingHold/liftTrainingHold have
 * already committed by the time this runs. The audit event is a SEPARATE
 * write on the platform's shared vocabulary table, which this commit
 * widens in place; in real environments that widening migration is
 * already applied under the OLD vocabulary, and an operator must
 * re-dispatch it after deploy. If code lands before that re-dispatch, an
 * uncaught audit-write failure here would 500 a request whose safety
 * action already succeeded -- the coach believes placing/lifting the hold
 * FAILED when the child is in fact held (or freed), and a retry then hits
 * a misleading 409/400 instead of the truth. Logged and swallowed instead:
 * the hold's own state is authoritative, and a lost audit row is a gap an
 * operator can close by re-dispatching, not a reason to misreport a
 * committed safety action as failed.
 */
async function auditHoldEvent(event: Parameters<typeof writePilotAuditEvent>[0]): Promise<void> {
  try {
    // shadow_mirror: false -- no mirrored shadow_events row is written. It
    // would carry the hold's reason_category ('medical' among them) and the
    // lift to the readers of /api/pilot/shadow/events tied to this athlete.
    // Today the family allow-list (FAMILY_ALLOWED_AUDIT_ENTITY_TYPES,
    // auditReadAllowlist.ts) is empty, so the athlete and their guardians read
    // no SHADOW_AUDIT_* row there anyway (Jason 2026-10-13, Q-1 on #1558); this
    // keeps the row off the feed for every reader, and if that list is ever
    // filled. A hold is a safety record about a child's health and conduct;
    // the hold itself is what the family is shown, by the routes built for
    // that, and the audit table keeps the record of who placed or lifted it.
    // Set here so no caller can forget it.
    await writePilotAuditEvent({ ...event, shadow_mirror: false });
  } catch (error) {
    const rawCode = error && typeof error === 'object' && 'code' in error ? (error as { code: unknown }).code : undefined;
    const code = sanitizedSqlState(rawCode);
    console.error({
      event: 'training-hold-audit-write-failed',
      hold_event_type: event.event_type,
      ...(code ? { code } : {}),
    });
  }
}

// A hold is a safety record about a child's health and conduct, and a coach decides on it. Every answer to this GET, an error included,
// tells a cache not to store it (RFC 9111: no-store; it is not a reliable or sufficient privacy mechanism on its own: this route's sign-in and
// reach checks are what protect the record).
export async function GET(request: NextRequest) {
  const response = await readTrainingHolds(request);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

async function readTrainingHolds(request: NextRequest): Promise<NextResponse> {
  try {
    const principal = await requirePrincipal(request);
    const role = principal.role;

    if (role === 'athlete') {
      if (!principal.athleteId) {
        return NextResponse.json({ ok: true, hold: null });
      }
      // Live row required: a session that outlived the athlete's deletion
      // carries the same id (OD-2026-09-29-002 item 10).
      await assertAthleteBelongsToOrganization(principal.organizationId, principal.athleteId);
      const hold = await getActiveTrainingHold(principal.organizationId, principal.athleteId);
      const current = hold ? await athleteFacing(principal.organizationId, hold) : null;
      // Past holds: asked for with ?past=1, and only an adult receives them. A
      // minor, an athlete with no date of birth on file, or no ?past=1 gets
      // exactly the answer above -- and so does anyone whose age or past holds
      // could not be read: the current hold is never lost to this read, and a
      // failure sends nothing that would tell a minor's screen anything. The
      // adult's screen reads a missing past_holds as "could not be read".
      if (request.nextUrl.searchParams.get('past') === '1') {
        try {
          if (await isAdultHere(principal.organizationId, principal.athleteId)) {
            const all = await listTrainingHolds(principal.organizationId, { athleteId: principal.athleteId });
            const pastHolds = all.filter((row) => row.status === 'lifted' || row.status === 'expired').map(ownPastHold);
            return NextResponse.json({ ok: true, hold: current, past_holds: pastHolds });
          }
        } catch (error) {
          console.error('training holds: past holds read failed', error instanceof Error ? error.name : 'unknown');
        }
      }
      return NextResponse.json({ ok: true, hold: current });
    }

    if (role === 'parent') {
      const athleteId = request.nextUrl.searchParams.get('athlete_id')?.trim() ?? '';
      if (!athleteId) throw new Error('Missing athlete_id');
      const linked = await guardianAthleteIds(principal.organizationId, principal.accountId);
      if (!linked.includes(athleteId)) {
        throw new Error('Forbidden: parent not linked to athlete');
      }
      const hold = await getActiveTrainingHold(principal.organizationId, athleteId);
      return NextResponse.json({ ok: true, hold: hold ? await athleteFacing(principal.organizationId, hold) : null });
    }

    if (!isStaff(role)) {
      throw new Error('Forbidden: role not allowed');
    }

    const athleteId = request.nextUrl.searchParams.get('athlete_id')?.trim() || undefined;
    const statusParam = request.nextUrl.searchParams.get('status');
    if (statusParam !== null && !['active', 'lifted', 'expired'].includes(statusParam)) {
      throw new Error('Unsupported status: must be active, lifted, or expired');
    }

    if (role === 'coach') {
      // A coach reads holds per athlete, through the same gym-reach gate
      // every other athlete-scoped read uses -- no org-wide hold roster.
      if (!athleteId) throw new Error('Missing athlete_id');
      await assertCoachReachesAthlete(principal.organizationId, athleteId);
    }

    const holds = await listTrainingHolds(principal.organizationId, {
      athleteId,
      status: (statusParam ?? undefined) as TrainingHoldStatus | undefined,
    });
    return NextResponse.json({ ok: true, holds });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    const role = principal.role;
    if (!isStaff(role)) {
      throw new Error('Forbidden: role not allowed');
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) throw new Error('Missing request body');

    const action = typeof body.action === 'string' ? body.action : '';

    if (action === 'place') {
      const athleteId = typeof body.athlete_id === 'string' ? body.athlete_id.trim() : '';
      if (!athleteId) throw new Error('Missing athlete_id');

      const scope = typeof body.scope === 'string' ? body.scope : '';
      // Placement validates against the OPERATIONAL subset, not the full
      // vocabulary: conditioning_only remains a valid TrainingHoldScope so
      // historical rows keep reading and rendering, but no new hold may be
      // placed with it -- see OPERATIONAL_TRAINING_HOLD_SCOPES.
      if (!OPERATIONAL_TRAINING_HOLD_SCOPES.includes(scope as TrainingHoldScope)) {
        if (scope === 'conditioning_only') {
          throw new ValidationError(
            'Unsupported scope: conditioning_only is not offered because nothing enforces it -- use all_training or contact_only',
          );
        }
        throw new Error('Unsupported scope: must be all_training or contact_only');
      }

      const reasonCategory = typeof body.reason_category === 'string' ? body.reason_category : '';
      if (!TRAINING_HOLD_REASON_CATEGORIES.includes(reasonCategory as TrainingHoldReasonCategory)) {
        throw new Error('Unsupported reason_category');
      }

      const athleteExplanation = typeof body.athlete_explanation === 'string' ? body.athlete_explanation.trim() : '';
      if (!athleteExplanation) {
        // NOT optional: a hold a child cannot read a reason for is a
        // punishment, not a safety measure.
        throw new Error('Missing athlete_explanation: the sentence the athlete reads is required');
      }

      const reasonText = typeof body.reason_text === 'string' ? body.reason_text.trim() : '';
      const liftConditionText = typeof body.lift_condition_text === 'string' ? body.lift_condition_text.trim() : '';
      for (const [name, value] of [
        ['athlete_explanation', athleteExplanation],
        ['reason_text', reasonText],
        ['lift_condition_text', liftConditionText],
      ] as const) {
        if (value.length > TEXT_FIELD_MAX) {
          throw new Error(`Unsupported ${name}: longer than ${TEXT_FIELD_MAX} characters`);
        }
      }

      let expiresAt: string | null = null;
      if (body.expires_at !== undefined && body.expires_at !== null) {
        if (typeof body.expires_at !== 'string' || Number.isNaN(Date.parse(body.expires_at))) {
          throw new Error('Unsupported expires_at: must be an ISO timestamp');
        }
        // A minute of headroom, not "any positive delta": the database
        // CHECK compares against placed_at, which is stamped by the DB's
        // own now() at insert time -- a value that clears this app-clock
        // check by a few milliseconds could still arrive at the insert
        // after the DB's clock has caught up to it, turning an accepted
        // request into a raw constraint-violation 500.
        const MIN_LEAD_MS = 60_000;
        if (Date.parse(body.expires_at) <= Date.now() + MIN_LEAD_MS) {
          throw new Error('Unsupported expires_at: must be at least a minute in the future');
        }
        expiresAt = new Date(body.expires_at).toISOString();
      }

      if (role === 'coach') {
        await assertCoachReachesAthlete(principal.organizationId, athleteId);
      } else {
        await assertAthleteBelongsToOrganization(principal.organizationId, athleteId);
      }

      const hold = await placeTrainingHold({
        organizationId: principal.organizationId,
        athleteId,
        scope: scope as TrainingHoldScope,
        reasonCategory: reasonCategory as TrainingHoldReasonCategory,
        reasonText,
        athleteExplanation,
        liftConditionText,
        placedByAccountId: principal.accountId,
        placedByRole: role === 'coach' ? 'coach' : role === 'admin' ? 'admin' : 'organization_admin',
        expiresAt,
      });

      await auditHoldEvent({
        event_type: 'safety_hold_placed',
        actor_account_id: principal.accountId,
        actor_role: principal.role,
        organization_id: principal.organizationId,
        entity_type: 'training_hold',
        entity_id: hold.hold_id,
        details: { athlete_id: athleteId, scope, reason_category: reasonCategory },
      });

      return NextResponse.json({ ok: true, hold });
    }

    if (action === 'lift') {
      const holdId = typeof body.hold_id === 'string' ? body.hold_id.trim() : '';
      if (!holdId) throw new Error('Missing hold_id');

      const liftNote = typeof body.lift_note === 'string' ? body.lift_note.trim() : '';
      if (liftNote.length > TEXT_FIELD_MAX) {
        throw new Error(`Unsupported lift_note: longer than ${TEXT_FIELD_MAX} characters`);
      }

      // The coach-authority check needs the hold's athlete BEFORE the lift.
      // "Not yours" and "not real" land on the same Missing error, so a
      // coach cannot probe hold ids across the roster.
      const existing = await getTrainingHoldById(principal.organizationId, holdId);
      if (!existing) throw new Error('Missing hold record');
      if (role === 'coach') {
        try {
          await assertCoachReachesAthlete(principal.organizationId, existing.athlete_id);
        } catch {
          throw new Error('Missing hold record');
        }
        // OD-2026-10-05-024 ruling 1: a coach can NOT lift a training hold an
        // admin set; only an admin can. Checked after the assignment gate, so
        // only a coach who can already see this hold learns who placed it.
        // Anything but a coach-placed hold is refused (fail closed).
        if (existing.placed_by_role !== 'coach') {
          throw new Error('Forbidden: only an organization admin can lift a hold an admin placed');
        }
      }

      const lifted = await liftTrainingHold(principal.organizationId, holdId, principal.accountId, liftNote);
      if (!lifted) throw new Error('Missing hold record');

      await auditHoldEvent({
        event_type: 'safety_hold_lifted',
        actor_account_id: principal.accountId,
        actor_role: principal.role,
        organization_id: principal.organizationId,
        entity_type: 'training_hold',
        entity_id: holdId,
        details: { athlete_id: lifted.athlete_id, note_written: liftNote.length > 0 },
      });

      return NextResponse.json({ ok: true, hold: lifted });
    }

    throw new Error('Unsupported action: must be place or lift');
  } catch (error) {
    return jsonError(error);
  }
}
