import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, assertAthleteBelongsToOrganization, requireRole } from '@/src/server/pilot/access';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { ConflictError, ValidationError } from '@/src/server/pilot/errors';
import { hiddenNotFound, jsonError, requirePrincipal } from '@/src/server/pilot/http';
import {
  castVote,
  createNomination,
  getNomination,
  listMembers,
  listNominations,
  listVotes,
  withdrawNomination,
} from '@/src/server/pilot/onePercentClub';

export const runtime = 'nodejs';

// 1% Club (module 127). Owner design, verbatim: "1,2,3 with the majority of
// coach and admin on the list vote to confirm".
//
// Role split:
//   NOMINATING (path 1, 2, or 3) is open to coaches, admins, and athletes --
//   an athlete may nominate themselves or a peer. Which of the three paths a
//   nomination took is derived server-side (role, or a verified milestone),
//   never accepted from the client.
//
//   VOTING is coach/admin only, per the owner's own words: the eligible list
//   is "coach and admin", not everyone who can nominate.
//
//   VIEWING the roster, an open nomination's tally, or who voted is
//   coach/admin only. An athlete who nominates does not get a vote-count
//   view back -- there is no page here that lets a nomination read like a
//   contest in progress to the person it is about.
//
//   WITHDRAWING an open nomination is coach/admin only: reversing a
//   nomination is kept a staff action so a peer cannot un-nominate a
//   teammate.
//
// A STAFF nominator must be able to reach the athlete they are nominating
// (assertActorCanAccessAthlete) -- filing a record about a child a coach has
// no relationship to is the same act here as anywhere else. The athlete path
// is deliberately not gated that way: self/peer nomination is path 3 above
// (source 'self_peer_nomination'), and the central gate admits an athlete
// only for themselves, which would delete peer nomination rather than secure
// it. Narrowing that is an owner decision about the design, not a gate fix.
//
// WHAT AN ATHLETE NOMINATOR GETS BACK (F-01, API authorization audit
// 2026-12-24; App Overwatch answered option A). Ungated nomination must not
// become a way to read a peer's record: ORGANIZATION_ROLE_MODEL.md denies an
// athlete "other athlete records". So an athlete is answered with a receipt
// only, the new nomination's id and status, picked field by field so a column
// added to the row later does not reach them. And every refusal
// createNomination raises about the nominee's standing (already a member, an
// open nomination, closed recently) reaches an athlete as one line with one
// status, 409, so the answer does not say which case applied. Coach and
// admin answers are unchanged. The role is the session's, never the body's.

const ATHLETE_NOMINATION_REFUSED = "This nomination can't be filed right now.";

const STAFF_ROLES = ['coach', 'organization_admin', 'admin'] as const;
const NOMINATOR_ROLES = ['coach', 'organization_admin', 'admin', 'athlete'] as const;

const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const isVoteValue = (value: unknown): value is 'yes' | 'no' => value === 'yes' || value === 'no';

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...STAFF_ROLES]);

    const nominationId = request.nextUrl.searchParams.get('nomination_id');
    if (nominationId) {
      const nomination = await getNomination(principal.organizationId, nominationId);
      if (!nomination) return hiddenNotFound();
      const votes = await listVotes(principal.organizationId, nominationId);
      return NextResponse.json({ item: nomination, votes });
    }

    const includeClosed = request.nextUrl.searchParams.get('include_closed') !== 'false';
    const [items, members] = await Promise.all([
      listNominations(principal.organizationId, includeClosed),
      listMembers(principal.organizationId),
    ]);
    return NextResponse.json({ items, members });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    const body = (await request.json()) as Record<string, unknown>;

    if (body.action === 'nominate') {
      requireRole(principal, [...NOMINATOR_ROLES]);

      const athleteId = text(body.athlete_id)?.trim();
      if (!athleteId) throw new ValidationError('nominate needs athlete_id.');
      if (principal.role !== 'athlete') {
        await assertActorCanAccessAthlete(principal, athleteId);
      } else if (principal.athleteId) {
        // An athlete nominator is not gated on the nominee (see above), but
        // the nominator must still be there: a session that outlived the
        // athlete's own deletion carries the same id (OD-2026-09-29-002 item
        // 10). The nominee's live row is required in createNomination, for
        // every role.
        await assertAthleteBelongsToOrganization(principal.organizationId, principal.athleteId);
      }

      let item: Awaited<ReturnType<typeof createNomination>>;
      try {
        item = await createNomination({
          organizationId: principal.organizationId,
          athleteId,
          nominatorAccountId: principal.accountId,
          nominatorRole: principal.role,
          nominatorAthleteId: principal.athleteId,
          note: text(body.note),
          claimedMilestoneKey: text(body.milestone_key) ?? null,
        });
      } catch (error) {
        // Every ConflictError createNomination throws is a sentence about the
        // nominee's standing; a refusal added there later is covered too.
        if (principal.role === 'athlete' && error instanceof ConflictError) {
          throw new ConflictError(ATHLETE_NOMINATION_REFUSED);
        }
        throw error;
      }
      if (!item) return hiddenNotFound();

      await audit(principal, 'create', item.nomination_id, {
        action: 'nominate',
        source: item.source,
        athlete_id: athleteId,
      });
      if (principal.role === 'athlete') {
        // A receipt only (F-01, see the header): not the nominee's name,
        // source or milestone, and not the caller's own account id (F-119) or
        // stored name either. Staff keep the row as it was.
        return NextResponse.json({ item: { nomination_id: item.nomination_id, status: item.status } });
      }
      return NextResponse.json({ item });
    }

    if (body.action === 'vote') {
      requireRole(principal, [...STAFF_ROLES]);

      const nominationId = text(body.nomination_id)?.trim();
      if (!nominationId) throw new ValidationError('vote needs nomination_id.');
      if (!isVoteValue(body.vote)) throw new ValidationError("vote must be 'yes' or 'no'.");

      const result = await castVote({
        organizationId: principal.organizationId,
        nominationId,
        voterAccountId: principal.accountId,
        voterRole: principal.role,
        vote: body.vote,
      });
      if (!result) return hiddenNotFound();

      await audit(principal, 'update', nominationId, {
        action: 'vote',
        vote: body.vote,
        majority_reached: result.tally.majority_reached,
      });
      return NextResponse.json(result);
    }

    if (body.action === 'withdraw') {
      requireRole(principal, [...STAFF_ROLES]);

      const nominationId = text(body.nomination_id)?.trim();
      const reason = text(body.reason)?.trim();
      if (!nominationId) throw new ValidationError('withdraw needs nomination_id.');
      if (!reason) throw new ValidationError('A withdrawal needs a reason -- it stays on the record with it.');

      const item = await withdrawNomination({
        organizationId: principal.organizationId,
        nominationId,
        reason,
      });
      if (!item) return hiddenNotFound();

      await audit(principal, 'update', nominationId, { action: 'withdraw', reason });
      return NextResponse.json({ item });
    }

    throw new ValidationError("action must be 'nominate', 'vote', or 'withdraw'.");
  } catch (error) {
    return jsonError(error);
  }
}

async function audit(
  principal: PilotPrincipal,
  eventType: 'create' | 'update',
  entityId: string,
  details: Record<string, unknown>,
) {
  await writePilotAuditEvent({
    event_type: eventType,
    actor_account_id: principal.accountId,
    actor_role: principal.role,
    organization_id: principal.organizationId,
    entity_type: 'one_percent_nomination',
    entity_id: entityId,
    details,
  });
}
