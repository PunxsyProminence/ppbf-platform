import { NextResponse, type NextRequest } from 'next/server';

import { jsonError, requirePrincipal, requireRole } from '@/src/server/pilot/http';
import {
  listPresentAthletes,
  setRunAthletePresent,
  staffPermittedAthletes,
} from '@/src/server/pilot/sessionRunAthletes';
import { SessionScriptRunError } from '@/src/server/pilot/sessionScriptRuns';
import { readStaffHoldWarning } from '@/src/server/pilot/trainingHolds';
import { readCheckInRestrictions } from '@/src/server/pilot/checkInRestrictionRead';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ runId: string }>;
}

// Who is in a session (audit finding F-067).
//
//   GET                              the athletes marked present in this run, by name, and the
//                                    gym's athletes the caller may mark (the live screen's picker)
//   POST { athlete_id, present }     mark one present, or take the mark back
//        optional tapped_ms_ago        whole milliseconds since the coach tapped, for a tap or
//                                     take-back kept in the open page and sent late (W4 item 7).
//                                     The mark records that time (never before the run began); on
//                                     a tied session the register treats it as a tap made then, so
//                                     an Absent or Excused set after it wins (OD-2026-10-21-004
//                                     ruling 1). Without it the tap counts as made now, as before.
//        optional page_id              the random in-memory id of the page that kept the tap (W4
//                                     item 7; #2182 round 12), stored nowhere with the tap. On a
//                                     tied session the register lets the tap win over an untouched
//                                     Absent that this run's own no-shows tap set from the same page,
//                                     which sends its kept saves in tap order. Without it, or from
//                                     another page, an Absent set after the tap wins, as above.
//        optional request_key          a kept tap's key, the same on every resend (OVERWATCH
//                                     7170099938 on #2178): recorded with the tap, so a resend of a
//                                     tap that landed writes nothing and is answered with the first
//                                     answer (replayed, and live), and the page decides whether its
//                                     earlier send landed by this key, never by the mark's state.
//
// STAFF ONLY, like every other route under runs/: coach, organization admin and the legacy admin
// name. platform_owner is refused (running a session is gym work, OD-2026-10-08-003 R2), and so
// are athlete, parent, board and every other role: who was in a session is a staff record with no
// athlete or parent view of the run (OD-2026-10-10-003 items 3 and 4). The one derived fact a family
// is given, whether their own child (or the athlete themselves) is on the floor now, comes from the
// on-the-floor route, not from here (lane W4-3; OD-2026-11-21-006, FN-0 F1).
//
// THE WRITE IS THE DELIVERING COACH'S, WHILE THE RUN IS LIVE, decided in the module with the
// run row locked; another coach's run answers exactly like a missing one. The module also
// requires the caller to be staff HERE and to reach the athlete, with one refusal for every
// reason, so the answer says nothing about an athlete id.
//
// THE READ NAMES ONLY ATHLETES THE CALLER MAY REACH: the live athletes of the caller's own gym
// (a coach's reach is the whole gym, OD-2026-10-11-007). The ids are computed on the server and
// are never taken from the request; the module filters on them in SQL. A run id of another gym,
// or one that does not exist, simply has nobody in it.
//
// A mark is session detail, not attendance (CT-13, docs/current/ATTENDANCE_PRECEDENCE.md), EXCEPT
// on a session tied to a class (D4, OD-2026-10-21-002): there the same tap writes that class's
// register, and `register` in the answer says what it did (created, already_present, flipped with
// the previous status, skipped with the reason, removed or kept on an untap). A register mark
// written for a held athlete carries the hold warning the register's own check-in gives
// (OD-2026-10-06-024 ruling 1: warn, never block).
const RUN_ROLES = ['coach', 'admin', 'organization_admin'] as const;

const NUL = '\u0000';

function badRequest(code: string) {
  return NextResponse.json({ error: code }, { status: 400 });
}

// A day at most: the page drops what it keeps at sign-out, and the role cache lasts 8 hours.
const TAPPED_MS_AGO_MAX = 24 * 60 * 60 * 1000;
// A kept tap's page id (W4 item 7, #2182 round 12) and request key (OVERWATCH 7170099938): text of 1
// to 200 characters, no NUL and no unpaired surrogate, as the no-shows tap's ids (runs/[runId]/route.ts).
const ID_TEXT_MAX = 200;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...RUN_ROLES]);
    const { runId } = await context.params;
    if (!runId.trim() || runId.includes(NUL)) return badRequest('RUN_ID_INVALID');

    const gym = await staffPermittedAthletes(principal);
    const present = await listPresentAthletes(principal.organizationId, [runId], gym.map((athlete) => athlete.athlete_id));
    return NextResponse.json(
      {
        present: present.map(({ athlete_id, full_name, marked_at }) => ({ athlete_id, full_name, marked_at })),
        // The picker: the same set, id and name only (OD-2026-10-11-007, a coach's reach is the whole gym).
        gym: gym.map(({ athlete_id, full_name }) => ({ athlete_id, full_name })),
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest, context: RouteContext) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...RUN_ROLES]);
    const { runId } = await context.params;
    if (!runId.trim() || runId.includes(NUL)) return badRequest('RUN_ID_INVALID');

    const body: unknown = await request.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return badRequest('INVALID_BODY');
    }
    const record = body as Record<string, unknown>;
    const extras = Object.keys(record).filter((key) => !['athlete_id', 'present', 'tapped_ms_ago', 'page_id', 'request_key'].includes(key));
    if (extras.length > 0) {
      return badRequest(`UNEXPECTED_FIELD:${extras.sort().join(',')}`);
    }
    const athleteId = typeof record.athlete_id === 'string' ? record.athlete_id.trim() : '';
    if (athleteId === '' || athleteId.includes(NUL)) {
      return badRequest('athlete_id');
    }
    if (typeof record.present !== 'boolean') {
      return badRequest('present');
    }
    // null is "not sent", as for the other optional fields a kept save may carry.
    const tappedMsAgo = record.tapped_ms_ago ?? undefined;
    if (
      tappedMsAgo !== undefined
      && (typeof tappedMsAgo !== 'number' || !Number.isSafeInteger(tappedMsAgo) || tappedMsAgo < 0 || tappedMsAgo > TAPPED_MS_AGO_MAX)
    ) {
      return badRequest('tapped_ms_ago');
    }
    // The page the tap was kept on: the register lets it win over that page's own no-shows Absent.
    const pageId = record.page_id ?? undefined;
    if (
      pageId !== undefined
      && (typeof pageId !== 'string' || pageId.trim() === '' || pageId.length > ID_TEXT_MAX || pageId.includes(NUL) || LONE_SURROGATE.test(pageId))
    ) {
      return badRequest('page_id');
    }
    // A kept tap's key: text of 1 to 200 characters, never blank, with no NUL and no unpaired
    // surrogate (jsonb could not store it in the tap's record), as for the run route's keys.
    const requestKey = record.request_key ?? undefined;
    if (
      requestKey !== undefined
      && (typeof requestKey !== 'string' || requestKey.trim() === '' || requestKey.length > ID_TEXT_MAX || requestKey.includes(NUL) || LONE_SURROGATE.test(requestKey))
    ) {
      return badRequest('request_key');
    }

    const { outcome, register, replayed, live } = await setRunAthletePresent({
      actor: {
        accountId: principal.accountId,
        role: principal.role,
        organizationId: principal.organizationId,
        athleteId: principal.athleteId,
      },
      runId,
      athleteId,
      present: record.present,
      // The server's clock less the page's count since the tap; no clock on the tablet is read.
      ...(tappedMsAgo === undefined ? {} : { tappedAt: new Date(Date.now() - tappedMsAgo).toISOString() }),
      ...(pageId === undefined ? {} : { pageId }),
      ...(requestKey === undefined ? {} : { requestKey }),
    });
    // The hold warning when the tap wrote a mark, and when a late kept tap marked the athlete here while
    // the register kept a change made after it (register_newer): the tap is then the athlete's only
    // check-in, and staff see the warning in both places (OD-2026-10-06-024 ruling 1; OVERWATCH
    // 7165860051 on #2182: "Same ruled warning, same words; no new warning").
    // A USA Boxing medical restriction in force is named the same way, with the Schedule check-in's own
    // read (lane LIVESESS-1 PR b, 18B-F1, what remains; OVERWATCH GO on #2709): the same roles (the read's
    // own MEDICAL_RESTRICTION_WRITER_ROLES check), after the mark is stored, 'unreadable' when the read
    // fails. It informs and blocks nothing. Nobody is beyond reach here: the tap above already refused an
    // athlete who is not live in this gym (staffRoleReachingAthlete), and a coach's reach is the whole
    // gym (OD-2026-10-11-007), so the scheduler's beyond-reach set would be empty for this athlete.
    const wroteRegister = register?.effect === 'created' || register?.effect === 'flipped' || register?.effect === 'register_newer';
    const [holdWarning, restrictionRead] = wroteRegister
      ? await Promise.all([
        readStaffHoldWarning(principal.role, principal.organizationId, athleteId),
        readCheckInRestrictions(principal.role, principal.organizationId, [athleteId], new Set<string>()),
      ])
      : [null, null];
    // Absent for a role that does not see it and when none is in force (as the scheduler sends it).
    const restrictionNote = restrictionRead === 'unreadable' ? restrictionRead : restrictionRead?.get(athleteId);
    return NextResponse.json({
      outcome,
      athlete_id: athleteId,
      present: record.present,
      ...(register ? { register } : {}),
      ...(holdWarning ? { hold_warning: holdWarning } : {}),
      ...(restrictionNote ? { restriction_note: restrictionNote } : {}),
      ...(replayed ? { replayed: true, live } : {}),
    });
  } catch (error) {
    if (error instanceof SessionScriptRunError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return jsonError(error);
  }
}
