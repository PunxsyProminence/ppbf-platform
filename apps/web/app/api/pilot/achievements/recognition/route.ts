import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import {
  InvalidAchievementInput,
  type RecognitionCursor,
  createRecognition,
  createRecognitionOnce,
  getCoachDisplayName,
  listRecognitionsForAthlete,
} from '@/src/server/pilot/achievements';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { withTransaction } from '@/src/server/pilot/db';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, parseSafeLimit, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

/**
 * RECOGNITION — a coach telling an athlete they did well.
 *
 * WHO MAY READ. The athlete it is about, their guardian, their coach, and the
 * organization admin — all of them through assertActorCanAccessAthlete, which
 * already refuses the board and the platform owner an athlete-scoped record.
 * There is no route that reads more than one athlete's recognitions, so there
 * is nowhere in this API to obtain the two lists a comparison would need.
 *
 * WHO MAY WRITE. Coaches and organization admins. An athlete cannot write their
 * own, and — deliberately — cannot write one for a peer either: kids handing
 * each other commendations is a popularity count with extra steps, and this is
 * specifically a coach's voice.
 *
 * WHAT IS NOT HERE. No PATCH and no DELETE. A recognition cannot be edited or
 * withdrawn through this API, which is the same rule the training card holds:
 * nothing an athlete has been given is taken back off them, and a compliment
 * that can be revoked is a lever rather than a gift.
 */

const RECOGNITION_SENDER_ROLES = ['coach', 'organization_admin', 'admin'] as const;
const RECOGNITION_READER_ROLES = ['coach', 'organization_admin', 'admin', 'athlete', 'parent'] as const;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The position "Show older" starts from: the two values of the last row read,
 * both or neither. `before_created_at` is the exact text this route handed out
 * as `next.created_at` (microseconds included); it is checked for shape and for
 * being a real day here, so a bad one is a 400 and not a database error.
 */
const CURSOR_TIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(\.\d{1,6})?(Z|[+-](0\d|1[0-5])(:?[0-5]\d)?)$/;

function readCursor(searchParams: URLSearchParams): RecognitionCursor | null {
  const createdAt = searchParams.get('before_created_at');
  const recognitionId = searchParams.get('before_recognition_id');
  if (createdAt === null && recognitionId === null) return null;
  if (!createdAt || !recognitionId || !recognitionId.trim()) {
    throw new ValidationError('before_created_at and before_recognition_id go together');
  }
  const match = CURSOR_TIME_PATTERN.exec(createdAt);
  if (!match) {
    throw new ValidationError('before_created_at must be a timestamp as this route returned it');
  }
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  const realDay = date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  if (!realDay || hour > 23 || minute > 59 || second > 59) {
    throw new ValidationError('before_created_at must be a real timestamp');
  }
  return { created_at: createdAt, recognition_id: recognitionId };
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...RECOGNITION_READER_ROLES]);

    const athleteId = request.nextUrl.searchParams.get('athlete_id');
    if (!athleteId) {
      throw new Error('Missing athlete_id');
    }

    await assertActorCanAccessAthlete(principal, athleteId);

    // After the athlete check, like every other parameter that reaches data.
    const after = readCursor(request.nextUrl.searchParams);
    const limit = parseSafeLimit(request.nextUrl.searchParams.get('limit'), 50, 100);
    const { items, next } = await listRecognitionsForAthlete(
      principal.organizationId,
      athleteId,
      limit ?? 50,
      after,
    );

    // `next`: where "Show older" starts, or null. Never a count.
    return NextResponse.json({ ok: true, items, next });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...RECOGNITION_SENDER_ROLES]);

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;

    const athleteId = typeof body.athlete_id === 'string' ? body.athlete_id.trim() : '';
    if (!athleteId) {
      throw new Error('Missing athlete_id');
    }

    // A coach may only recognize an athlete they are assigned to. Same boundary
    // as every other athlete-scoped write on this platform.
    await assertActorCanAccessAthlete(principal, athleteId);

    // Never from the body. See deriveCoachDisplayName: a signature the sender
    // supplies is one the sender can forge, and being able to believe who said
    // it is most of what this feature is.
    const coachDisplayName = await getCoachDisplayName(principal.organizationId, principal.accountId);

    // LOSTREPLY-1 (23F-F10): an optional UUID the page keeps per intended send.
    const requestId = body.recognition_id;
    if (requestId !== undefined && (typeof requestId !== 'string' || !UUID_PATTERN.test(requestId))) {
      throw new InvalidAchievementInput('recognition_id must be a UUID.');
    }

    // ONE TRANSACTION for the recognition and its audit row. They were two
    // autocommit writes: a failed audit write answered an error for a
    // recognition already saved, the page said "Try it again", and the retry
    // saved a second one that this API can never remove. Now a failed audit
    // write rolls the recognition back, so the retry is honest. The reads
    // above stay outside, so the transaction holds one connection only.
    const recognition = await withTransaction(async (client) => {
      const input = {
        organizationId: principal.organizationId,
        athleteId,
        coachAccountId: principal.accountId,
        coachDisplayName,
        kind: typeof body.kind === 'string' ? body.kind : '',
        note: typeof body.note === 'string' ? body.note : '',
      };
      let saved;
      if (typeof requestId === 'string') {
        // The same id is the same recognition: no second row, the same
        // answer, and no second audit row (the first send wrote its own).
        const once = await createRecognitionOnce({ ...input, requestId }, client);
        if (once.replayed) return once.recognition;
        saved = once.recognition;
      } else {
        saved = await createRecognition(input, client);
      }

      /* Audited like every other write. The audit row carries the KIND and never
         the note: the note is a coach speaking to one athlete, and copying it
         into an operational log gives it a second life in a surface the athlete
         does not read. */
      await writePilotAuditEvent({
        event_type: 'create',
        actor_account_id: principal.accountId,
        actor_role: principal.role,
        organization_id: principal.organizationId,
        entity_type: 'recognition',
        entity_id: saved.recognition_id,
        details: { athlete_id: athleteId, kind: saved.kind },
      }, client);
      return saved;
    });

    return NextResponse.json({ ok: true, recognition }, { status: 201 });
  } catch (error) {
    if (error instanceof InvalidAchievementInput) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return jsonError(error);
  }
}
