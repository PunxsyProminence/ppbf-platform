// GET/PATCH /api/pilot/shadow/film-study/proposals — the coach's acceptance
// gate for Film Study observations (#103, safety design owner-approved
// 2026-07-31).
//
// Vision output is an AI observation about an identifiable minor, so it never
// touches an athlete record on its own: it lands as a proposal and waits here.
// GET is the queue; PATCH is the human attestation that settles one.
//
// This ships BEFORE the executor deliberately. A producer without a reviewer
// is how the feedback queue ended up with no exit at all (audit C1/C2, #122),
// so the exit exists first and the executor lands into a surface that can
// already clear it.
import { NextResponse, type NextRequest } from 'next/server';
import { assertVideoIsFilmStudyMedia } from '@/src/server/pilot/videoDestination';
import { assertVideoConcernsAthlete } from '@/src/server/pilot/videoAthleteScope';

import { accessibleAthleteIds, assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { listFilmStudyProposalEscalations } from '@/src/server/pilot/compliance';
import { writeUnderFilmStudyConsent } from '@/src/server/pilot/filmStudyConsent';
import { isUuid, jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { openDraftVideoIds } from '@/src/server/pilot/openDraftVideos';
import {
  createCoachReportedObservation,
  getFilmStudyProposal,
  listFilmStudyProposalAthleteIds,
  listFilmStudyProposals,
  resolveFilmStudyProposal,
  type FilmStudyProposalVerdict,
} from '@/src/server/pilot/shadowFilmStudyProposals';

export const runtime = 'nodejs';

// Accepting an observation about an athlete is a coaching act, so it is
// restricted to the roles that carry coaching authority. platform_owner is
// absent by the Omega doctrine in shadowRoleSets.ts: broader in breadth,
// strictly NARROWER in depth, and per-athlete observations are depth.
const PROPOSAL_REVIEWER_ROLES = ['coach', 'organization_admin', 'admin'] as const;

const VERDICTS = new Set<string>(['accepted', 'rejected', 'corrected']);

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...PROPOSAL_REVIEWER_ROLES]);

    const params = request.nextUrl.searchParams;
    const stateParam = params.get('state') ?? 'pending';
    if (stateParam !== 'pending' && stateParam !== 'all') {
      throw new Error('Missing state: expected "pending" or "all"');
    }

    // Every proposal is an observation about one athlete, so every row this
    // returns is limited to athletes the reader may reach. Without athlete_id
    // this used to list the whole gym's queue: a coach saw observations about
    // athletes they are neither assigned to nor covering.
    const athleteId = params.get('athlete_id');
    let athleteIds: string[];
    if (athleteId) {
      // Narrowing to one athlete is a per-athlete read, so it takes the same
      // access check every other athlete-scoped read takes.
      await assertActorCanAccessAthlete(principal, athleteId);
      athleteIds = [athleteId];
    } else {
      // The Film Study page asks for the whole queue. It gets the part of it
      // this reader may see: the athletes the queue names, filtered through
      // the batched form of the same gate (assigned or actively covering for
      // a coach, live athletes of the gym for an admin). The filter then runs
      // in SQL, before the row limit, so hidden rows cannot crowd out visible
      // ones.
      const candidates = await listFilmStudyProposalAthleteIds({
        organizationId: principal.organizationId,
        state: stateParam,
      });
      athleteIds = [...await accessibleAthleteIds(principal, candidates)];
    }

    const proposals = await listFilmStudyProposals({
      organizationId: principal.organizationId,
      state: stateParam,
      athleteIds,
    });

    // VIDSTATE-1 (14E-F5): each proposal carries the filings already made
    // from it, so a reload shows it as escalated instead of offering Escalate
    // again. Read only for the proposals above, which are already limited to
    // athletes this reader may reach; only the rule name and severity travel.
    // A failed read never fails the queue: the proposals go out without the
    // field, as before this read existed, and a repeat filing under the same
    // rule is still refused by the violations POST (409).
    let escalations: Awaited<ReturnType<typeof listFilmStudyProposalEscalations>> | null = null;
    try {
      escalations = await listFilmStudyProposalEscalations(
        principal.organizationId,
        proposals.map((proposal) => proposal.proposal_id),
      );
    } catch (error) {
      const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
      console.warn('film-study proposals escalation read failed', { code: typeof code === 'string' ? code : null });
    }

    return NextResponse.json({
      ok: true,
      proposals: escalations === null
        ? proposals
        : proposals.map((proposal) => ({
          ...proposal,
          escalations: escalations.get(proposal.proposal_id) ?? [],
        })),
    });
  } catch (error) {
    return jsonError(error);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...PROPOSAL_REVIEWER_ROLES]);

    const body = (await request.json().catch(() => ({}))) as {
      proposal_id?: unknown;
      verdict?: unknown;
      notes?: unknown;
      corrected_observation_text?: unknown;
    };

    const proposalId = typeof body.proposal_id === 'string' ? body.proposal_id.trim() : '';
    const verdict = typeof body.verdict === 'string' ? body.verdict : '';
    const notes = typeof body.notes === 'string' ? body.notes : null;
    const correctedObservationText = typeof body.corrected_observation_text === 'string'
      ? body.corrected_observation_text
      : null;

    if (!proposalId || !isUuid(proposalId)) {
      throw new Error('Missing proposal_id');
    }
    if (!VERDICTS.has(verdict)) {
      throw new Error('Missing verdict: expected "accepted", "rejected" or "corrected"');
    }

    // Loaded before settling so the athlete-access check runs against the
    // proposal's real subject rather than anything the caller supplied.
    const existing = await getFilmStudyProposal(principal.organizationId, proposalId);
    if (!existing) {
      throw new Error('Not found: film study proposal');
    }
    await assertActorCanAccessAthlete(principal, existing.athlete_id);

    // While a pose draft on this video is open its notes are held from every
    // coach (openDraftVideos.ts). The verdict is still recorded; the answer
    // leaves the wording out. Asked first, so a failed read records nothing.
    const held = (await openDraftVideoIds(principal.organizationId)).includes(existing.video_session_id);

    const settled = await resolveFilmStudyProposal({
      organizationId: principal.organizationId,
      proposalId,
      verdict: verdict as FilmStudyProposalVerdict,
      reviewerAccountId: principal.accountId,
      reviewerRole: principal.role,
      notes,
      correctedObservationText,
    });

    // The proposal exists and the caller may see it, so the only way to reach
    // here is that somebody already settled it. Say that, rather than
    // reporting a 404 for a row the reviewer is looking at.
    if (!settled) {
      return NextResponse.json(
        {
          ok: false,
          error: `This proposal was already ${existing.review_state === 'pending_review' ? 'settled' : existing.review_state}`
            + ' by another reviewer. A recorded verdict cannot be replaced.',
          review_state: existing.review_state,
        },
        { status: 409 },
      );
    }

    await writePilotAuditEvent({
      event_type: 'update',
      actor_account_id: principal.accountId,
      actor_role: principal.role,
      organization_id: principal.organizationId,
      entity_type: 'shadow_film_study_proposal',
      entity_id: proposalId,
      details: {
        action: 'film_study_proposal_verdict',
        verdict,
        origin: settled.origin,
        athlete_id: settled.athlete_id,
        video_session_id: settled.video_session_id,
        model_deployment: settled.model_deployment ?? '',
        frames_analyzed: settled.frames_analyzed ?? 0,
        // Recorded so the audit trail shows a correction changed the wording,
        // without reproducing an observation about a minor into the audit log.
        corrected: settled.corrected_observation_text !== null,
        notes: notes ?? '',
      },
    });

    return NextResponse.json({
      ok: true,
      proposal: held ? { ...settled, observation_text: null, corrected_observation_text: null } : settled,
    });
  } catch (error) {
    return jsonError(error);
  }
}

/**
 * POST — the missed detection: a coach records an observation the model never
 * proposed.
 *
 * Until this existed the queue could only hold the vision pipeline's own
 * output, so the review record was blind to what the model failed to say. A
 * model offering one easy observation per video and having it accepted scored
 * the same as one that found everything.
 *
 * The entry lands `pending_review` like any other row rather than
 * pre-accepted, so it keeps both exits: a mis-entered observation about a
 * minor must be retractable (#122).
 */
export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...PROPOSAL_REVIEWER_ROLES]);

    const body = (await request.json().catch(() => ({}))) as {
      athlete_id?: unknown;
      video_session_id?: unknown;
      observation_text?: unknown;
    };

    const athleteId = typeof body.athlete_id === 'string' ? body.athlete_id.trim() : '';
    const videoSessionId = typeof body.video_session_id === 'string'
      ? body.video_session_id.trim()
      : '';
    const observationText = typeof body.observation_text === 'string'
      ? body.observation_text.trim()
      : '';

    if (!athleteId) {
      throw new Error('Missing athlete_id');
    }
    if (!videoSessionId) {
      throw new Error('Missing video_session_id');
    }
    if (!observationText) {
      throw new Error('Missing observation_text');
    }

    // Same per-athlete access check every athlete-scoped write takes. Writing
    // an observation about an athlete is at least as sensitive as reading one.
    await assertActorCanAccessAthlete(principal, athleteId);

    // Clearing the athlete says nothing about the video. Without this a coach
    // cleared for one child could file an observation about them against
    // another child's bout (audit CL-A16). Checked after the athlete gate so
    // this refusal adds nothing to probe with about children the caller
    // cannot reach. Missing, another gym's and another child's video all
    // answer the same here, and it runs BEFORE the destination check below
    // (audit CL-B12): a video not of this athlete is refused as such, never
    // as "teaching footage", so a distinct refusal cannot confirm a stray
    // video id exists.
    await assertVideoConcernsAthlete(principal.organizationId, videoSessionId, athleteId);

    /*
     * A COACH-REPORTED OBSERVATION IS FILM STUDY. Teaching footage is not
     * coaching film and may not be written about as though it were.
     *
     * This route had no video lookup at all before, so the guard also starts
     * refusing an id that does not exist or belongs to another gym. That is a
     * wider refusal than the boundary strictly needs and it is the right
     * direction: an observation citing a video this organization cannot see
     * was never a sound row.
     */
    await assertVideoIsFilmStudyMedia(principal.organizationId, videoSessionId);

    // AND THE GUARDIANS' CONSENT, THE SAME QUESTION THE MODEL PATH ASKS. The
    // video-analysis request and the worker both run assertFilmStudyConsent
    // (the athlete named here, the athlete the video is filed under, and
    // every live tag subject: signed, covering video, not withdrawn); this
    // write about the same footage did not ask at all. Asked inside the
    // insert's own transaction, holding the guardian links, so a withdrawal
    // cannot land between the check and the row. The refusal is the gate's
    // own (409 withdrawn / photo-only / no consent on file, 404 for a tag on
    // a deleted athlete), the same answers Film Study gives.
    const proposal = await writeUnderFilmStudyConsent(
      principal.organizationId,
      videoSessionId,
      athleteId,
      (client) => createCoachReportedObservation({
        organizationId: principal.organizationId,
        athleteId,
        videoSessionId,
        observationText,
        reportedByAccountId: principal.accountId,
      }, client),
    );

    await writePilotAuditEvent({
      event_type: 'create',
      actor_account_id: principal.accountId,
      actor_role: principal.role,
      organization_id: principal.organizationId,
      entity_type: 'shadow_film_study_proposal',
      entity_id: proposal.proposal_id,
      details: {
        action: 'film_study_coach_reported_observation',
        origin: proposal.origin,
        athlete_id: proposal.athlete_id,
        video_session_id: proposal.video_session_id,
      },
    });

    return NextResponse.json({ ok: true, proposal }, { status: 201 });
  } catch (error) {
    return jsonError(error);
  }
}
