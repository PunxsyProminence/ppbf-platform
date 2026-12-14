import { NextResponse, type NextRequest } from 'next/server';

import { isOrganizationAdminRole } from '@/src/server/pilot/access';
import { jsonError, parseSafeLimit, requirePrincipal } from '@/src/server/pilot/http';
import { readReleasedTeachingFootage } from '@/src/server/pilot/teachShadow/releasedFootage';
import { readFileFacts, readForListOrSkip, readTakeMarks } from '@/src/server/pilot/teachShadow/takeMarks';

import { requireAnnotator } from '../../calibration/annotatorGate';

export const runtime = 'nodejs';

/**
 * Teaching footage that is in circulation, and what labelling hangs off it.
 *
 * READ ONLY, and org-scoped from the session -- never from the caller.
 *
 * TWO LISTS, ONE ROUTE (SHADOW-1 17G-F10; Jason, 2026-12-10: "A: All coaches'
 * footage (Recommended)"):
 *   no `scope`    the Teach Shadow home's list, which offers archive: scoped
 *                 as described below, ready and archived rows.
 *   `scope=gym`   the cut screen's picker: every annotator (coach or
 *                 organization admin) gets the whole gym's teaching footage,
 *                 'ready' rows only. Cutting, the footage stream and the
 *                 marks write are already gym-wide (assertVideoClippable and
 *                 an organization-scoped write); only this list was narrower.
 *                 It offers no archive, and archive keeps its own uploader
 *                 check (video/[videoId]/archive/route.ts).
 *   anything else 400, nothing read.
 *
 * ITS OWN ROUTE RATHER THAN A SECOND MODE OF .../held, which is named for, and
 * documented as, footage that has NOT been released. Teaching one route two
 * meanings is how the Film Study separation got lost the first time, and a
 * route whose name contradicts its payload costs more later than a second
 * twenty-line file costs now.
 *
 * THE HOME LIST IS SCOPED TO THE READER'S OWN UPLOADS unless they are an
 * organization admin -- the same authority the archive path enforces, so it is
 * a list of what the reader can archive. The cut list (`scope=gym`, above) is
 * what any annotator may cut, which is the whole gym's ready footage.
 *
 * NO ATHLETE NAME CROSSES IT, like the rest of this area.
 *
 * NO AUDIT ROW: a list read of footage that names nobody. An audit write on
 * every page load would bury the writes that matter.
 *
 * THE TAKE MARKS (lane PUNCH-1, PR 2b; plan #2390, Q3 A): who is in each
 * file's take and how the file was filmed, so the cut screen can mark takes
 * filmed before the capture screen had marks. Read through takeMarks.ts only.
 * Before the capture-take-marks migration, or if either read fails for any
 * reason, `marks_available` is false and the items carry no `marks` and no
 * `file_facts`: the list is how a coach reaches their footage, and the marks
 * gate nothing. (Each item now always carries its `capture_take_id` and
 * `training_context`, from releasedFootage.ts.)
 * The angle in `file_facts` is also what the Teach Shadow home's released
 * list and the cut screen's picker show for the file (2a-Q1 A).
 */
export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireAnnotator(principal);

    const { searchParams } = new URL(request.url);
    const limit = parseSafeLimit(searchParams.get('limit'), 50, 100);
    if (limit === null) {
      return NextResponse.json({ error: 'Invalid limit parameter' }, { status: 400 });
    }

    const scope = searchParams.get('scope');
    if (scope !== null && scope !== 'gym') {
      return NextResponse.json({ error: 'Invalid scope parameter' }, { status: 400 });
    }
    const cutList = scope === 'gym';

    // Decided HERE, from the session. The home list is the archive queue, and
    // widening a coach there would offer archive on footage they may not
    // archive. The cut list widens to the whole gym and drops archived rows,
    // so it is not an archive queue (17G-F10).
    const uploaderAccountId = cutList || isOrganizationAdminRole(principal.role)
      ? null
      : principal.accountId;

    const released = await readReleasedTeachingFootage(
      principal.organizationId,
      uploaderAccountId,
      limit,
      { readyOnly: cutList },
    );
    if (released.items.length === 0) return NextResponse.json({ ok: true, ...released, marks_available: false });

    const [marks, facts] = await Promise.all([
      readForListOrSkip('released footage take', () => readTakeMarks(principal.organizationId, [...new Set(released.items.map((item) => item.capture_take_id))])),
      readForListOrSkip('released footage file', () => readFileFacts(principal.organizationId, released.items.map((item) => item.video_session_id))),
    ]);
    if (marks === 'not_applied' || facts === 'not_applied') {
      return NextResponse.json({ ok: true, ...released, marks_available: false });
    }
    const items = released.items.map((item) => {
      const take = marks.get(item.capture_take_id);
      const file = facts.get(item.video_session_id);
      return {
        ...item,
        marks: take
          ? { fighter1: take.fighter1, fighter2: take.fighter2, adultsOnlyConfirmedAt: take.adultsOnlyConfirmedAt }
          : null,
        file_facts: {
          cameraAngle: file?.cameraAngle ?? null,
          cameraHeight: file?.cameraHeight ?? null,
          frameWidthPx: file?.frameWidthPx ?? null,
          frameHeightPx: file?.frameHeightPx ?? null,
          syncCueMs: file?.syncCueMs ?? null,
        },
      };
    });
    return NextResponse.json({ ok: true, items, marks_available: true });
  } catch (error) {
    return jsonError(error);
  }
}
