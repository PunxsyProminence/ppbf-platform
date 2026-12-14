import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { ValidationError } from '@/src/server/pilot/errors';
import { hiddenNotFound, jsonError, parseSafeLimit, requirePrincipal } from '@/src/server/pilot/http';
import { medicalRestrictionNote } from '@/src/server/pilot/medicalRestrictions';
import {
  ATTEMPT_PAGE_DEFAULT,
  ATTEMPT_PAGE_MAX,
  CONTEXT_ID_REFUSAL,
  isAttemptContextType,
  isAttemptMetricKind,
  listAttemptsPage,
  MAX_PARTIAL_TEXT_LENGTH,
  recordAttempt,
  isAttemptId,
  ATTEMPT_ID_INVALID,
} from '@/src/server/pilot/trainingAttempts';

export const runtime = 'nodejs';

// The attempts ledger. Staff record for their athletes; an athlete records
// and reads their OWN attempts (assertActorCanAccessAthlete is the standing
// authority on which athlete a caller may touch -- an athlete principal
// passes only for themselves). Parents deliberately have no write here and
// no read either in v1: an athlete's failure log is training data between
// athlete and coach, not a family scoreboard.

const ATTEMPT_ROLES = ['coach', 'organization_admin', 'admin', 'athlete'] as const;

// FAIL-1 (CAP-G-002): marking an attempt partly done is a staff judgement of
// what happened, so the athlete records their own attempts but never marks one
// (OVERWATCH on #2495, Q1 B: every staff role that may record an attempt).
const PARTIAL_MARK_ROLES = ['coach', 'organization_admin', 'admin'] as const;

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...ATTEMPT_ROLES]);

    const athleteId = request.nextUrl.searchParams.get('athlete_id')?.trim();
    if (!athleteId) throw new ValidationError('Missing athlete_id.');
    await assertActorCanAccessAthlete(principal, athleteId);

    const metricKind = request.nextUrl.searchParams.get('metric_kind') ?? undefined;
    if (metricKind !== undefined && !isAttemptMetricKind(metricKind)) {
      throw new ValidationError('Unknown metric_kind.');
    }

    // CAPS-1: "Show older". The cursor is the last row the reader holds; both
    // halves or neither. The access check above has already passed.
    const beforeAt = request.nextUrl.searchParams.get('before_at');
    const beforeId = request.nextUrl.searchParams.get('before_id');
    if ((beforeAt === null) !== (beforeId === null)) {
      throw new ValidationError('before_at and before_id go together.');
    }
    let before: { attemptedAt: string; attemptId: string } | undefined;
    if (beforeAt !== null && beforeId !== null) {
      const when = new Date(beforeAt);
      if (beforeAt.trim() === '' || beforeId.trim() === '' || Number.isNaN(when.getTime())) {
        throw new ValidationError('before_at must be a date and before_id an attempt id.');
      }
      before = { attemptedAt: when.toISOString(), attemptId: beforeId };
    }
    const limit = parseSafeLimit(request.nextUrl.searchParams.get('limit'), ATTEMPT_PAGE_DEFAULT, ATTEMPT_PAGE_MAX);
    if (limit === null) throw new ValidationError('Invalid limit parameter.');

    const { items, hasMore } = await listAttemptsPage(principal.organizationId, athleteId, {
      metricKind,
      limit,
      before,
    });
    return NextResponse.json({ items, has_more: hasMore });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...ATTEMPT_ROLES]);

    const body = (await request.json()) as {
      athlete_id?: string;
      context_type?: string;
      context_id?: string | null;
      metric_kind?: string;
      target_value?: number | null;
      achieved_value?: number;
      note?: string;
      partial?: { held?: unknown; did_not_hold?: unknown } | null;
      attempt_id?: unknown;
    };

    // Checked before anything is read or written: an athlete sending a mark is
    // refused, and no attempt is saved without the mark it was sent with.
    let partial: { held: string; didNotHold: string } | null = null;
    if (body.partial !== undefined && body.partial !== null) {
      requireRole(principal, [...PARTIAL_MARK_ROLES]);
      const held = typeof body.partial.held === 'string' ? body.partial.held.trim() : '';
      const didNotHold = typeof body.partial.did_not_hold === 'string' ? body.partial.did_not_hold.trim() : '';
      if (!held || !didNotHold) {
        throw new ValidationError('A partly-done attempt needs what held and what did not hold.');
      }
      if (held.length > MAX_PARTIAL_TEXT_LENGTH || didNotHold.length > MAX_PARTIAL_TEXT_LENGTH) {
        throw new ValidationError(`What held and what did not hold are each at most ${MAX_PARTIAL_TEXT_LENGTH} characters.`);
      }
      partial = { held, didNotHold };
    }

    // ATTEMPTLINK-1: a retry carries the id its first try was sent with.
    if (body.attempt_id !== undefined && body.attempt_id !== null && !isAttemptId(body.attempt_id)) {
      throw new ValidationError(ATTEMPT_ID_INVALID);
    }

    const athleteId = body.athlete_id?.trim();
    if (!athleteId) throw new ValidationError('Missing athlete_id.');
    await assertActorCanAccessAthlete(principal, athleteId);

    if (!isAttemptMetricKind(body.metric_kind)) {
      throw new ValidationError('Unknown metric_kind.');
    }
    if (body.context_type !== undefined && !isAttemptContextType(body.context_type)) {
      throw new ValidationError('Unknown context_type.');
    }
    // ATTEMPTS-1 (26E-F2): an id is text or absent; recordAttempt checks it
    // names a record of this athlete in this organization.
    if (body.context_id !== undefined && body.context_id !== null && typeof body.context_id !== 'string') {
      throw new ValidationError(CONTEXT_ID_REFUSAL);
    }
    const achieved = body.achieved_value;
    if (typeof achieved !== 'number' || !Number.isFinite(achieved) || achieved < 0) {
      throw new ValidationError('achieved_value must be a non-negative number.');
    }
    const target = body.target_value ?? null;
    if (target !== null && (typeof target !== 'number' || !Number.isFinite(target) || target <= 0)) {
      throw new ValidationError('target_value must be a positive number when provided.');
    }

    // USA Boxing medical restriction (P22b, Q8). Read before the write so a
    // failed read writes nothing; recordAttempt refuses the sparring contexts
    // itself. Anything below sparring saves and carries the note.
    const restrictionNote = await medicalRestrictionNote({ organizationId: principal.organizationId, athleteId });

    const item = await recordAttempt({
      organizationId: principal.organizationId,
      athleteId,
      contextType: body.context_type,
      contextId: body.context_id ?? null,
      metricKind: body.metric_kind,
      targetValue: target,
      achievedValue: achieved,
      note: body.note,
      partial,
      recordedByAccountId: principal.accountId,
      ...(typeof body.attempt_id === 'string' ? { attemptId: body.attempt_id } : {}),
    });

    if (!item) return hiddenNotFound();
    return NextResponse.json({ item, ...(restrictionNote ? { medical_restriction_note: restrictionNote } : {}) });
  } catch (error) {
    return jsonError(error);
  }
}
