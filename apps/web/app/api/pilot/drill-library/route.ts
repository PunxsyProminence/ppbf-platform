import { NextResponse, type NextRequest } from 'next/server';

import { requireRole } from '@/src/server/pilot/access';
import { COACHING_CONTENT_READER_ROLES } from '@/src/server/pilot/coachingContentAccess';
import {
  getAthleteDrillDetail,
  getDrillWithDetail,
  listAthleteDrillLibrary,
  listDrillLibrary,
  listReferenceLifecycles,
} from '@/src/server/pilot/drillLibraryV3';
import { editLibraryDrill, parseDrillLibraryEdit } from '@/src/server/pilot/drillLibraryEdit';
import { listFloorValidations } from '@/src/server/pilot/drillFloorValidations';
import { readReferenceHomeSafe } from '@/src/server/pilot/drillHomeSafeMarks';
import { resolveDrillGroundingEvidence } from '@/src/server/pilot/drillGroundingEvidence';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { roleEquals } from '@/src/server/pilot/roleAlias';

export const runtime = 'nodejs';

// Read-only browse over pilot.drill_library. GET without drill_id lists
// (filterable by discipline/category/difficulty/skill_id/related_skill_id/
// family_id); GET with drill_id returns one drill's detail, which
// getDrillWithDetail already assembles with all three A/B/C scale levels
// TOGETHER -- the coach picks a level at delivery time, this route never picks
// one for them.
//
// skill_id AND related_skill_id ARE NOT THE SAME QUESTION, and the older one
// did not change meaning when the newer one arrived. skill_id still matches the
// PRIMARY owner alone; related_skill_id matches the primary owner or any
// secondary skill relationship. Widening skill_id in place would have been the
// smaller diff and the wrong one: every existing caller asking who owns a drill
// would have started receiving drills it does not own, without being edited.
//
// family_id IS A THIRD QUESTION AT A DIFFERENT LEVEL, and it arrived the same
// way for the same reason. It takes a promoted family -- SKILL-01..SKILL-12 --
// not a skill code, and the family is expanded to its member codes before any
// comparison reaches a skill column. Both existing parameters keep their exact
// meaning. A family with no approved crosswalk is refused with a 400 rather
// than answered with an empty list, because an empty list would read as "this
// family has no drills" and that is not what happened.
//
// WHO MAY BROWSE was an open question this route used to answer alone, with
// "any authenticated role can browse the library; it carries no athlete data".
// The second half of that is still true and is why the answer is as wide as it
// is. The first half is now decided centrally, because the sibling
// /api/pilot/drills serves the same class of content and disagreed:
// coachingContentAccess.ts holds the one policy, and the board is excluded
// from it. Isolation is unchanged either way -- the reads below take the
// principal's organization and accept no other.
export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...COACHING_CONTENT_READER_ROLES]);

    const { searchParams } = new URL(request.url);
    const drillId = searchParams.get('drill_id');

    // W-D2, owner rule of 2026-09-17. The role gate above is UNCHANGED and
    // still admits all eight reader roles -- an athlete is as entitled to reach
    // this route as they ever were. What changed is what the route hands back
    // to the readers who do not author drills.
    //
    // Two narrowings, both on the non-author branch only:
    //   WHICH DRILLS -- only reference drills this gym has adopted and still
    //                   runs. Before this, an athlete session could enumerate
    //                   the entire active reference corpus by URL, which made
    //                   OD-2026-09-16-001's "athletes read reference content
    //                   only after promotion" true of the UI and false of the API.
    //   WHICH FIELDS -- instructional and safety material only. The coach shapes
    //                   carry the drill's authoring lineage, its grounding claim
    //                   ids, its content class and who wrote it; none of that
    //                   belongs on a minor's screen.
    //
    // THE BRANCH WAS ATHLETE-ONLY until issue #1475 Part D. A parent, a
    // volunteer, a staff member and the platform owner then received the coach
    // shapes, and with them created_by_account_id -- a staff account id --
    // beside created_by_role, source_ref, grounding_claim_ids and
    // field_provenance. They read the athlete projection now
    // (OD-2026-10-06-025 ruling 2: families see a coach's display name, never
    // the internal account id).
    //
    // The authors -- coach and organization admin, with the legacy 'admin' row
    // name -- read the same drill shapes as before, and also receive a
    // `lifecycle` key beside them (W-D4C, below): where a reference stands in
    // this gym, including what it retired, is governance for the people who
    // promote, retire and restore. Board is still refused by the gate.
    // Compared by name rather than held in a role array: this route's only
    // role list is the shared reader policy.
    const isAuthor = roleEquals(principal.role, 'coach') || roleEquals(principal.role, 'organization_admin');

    if (drillId) {
      // Four different reasons to say no -- not promoted, promotion retired,
      // reference retracted, another gym's drill -- deliberately answer
      // identically, so the response cannot be used to probe what exists.
      const detail = isAuthor
        ? await getDrillWithDetail(principal.organizationId, drillId)
        : await getAthleteDrillDetail(principal.organizationId, drillId);
      if (!detail) {
        return NextResponse.json({ error: 'DRILL_NOT_FOUND' }, { status: 404 });
      }
      if (!isAuthor) {
        return NextResponse.json({ drill: detail });
      }
      // Authors also get where this drill stands in their gym (W-D4C): the
      // decision surface for Promote, Retire and Restore reads it from here,
      // fresher than the list. Derived on every read from durable rows.
      // Beside the lifecycle: whether a coach of this gym has floor-tested
      // this version (OD-2026-10-06-026 ruling 3), which Promote needs to know.
      // And what each grounding claim id points at in the Library (audit
      // 2026-10-17 item 11) -- found, not cleared for use, or not found -- so
      // the coach opens the evidence rather than reading a bare id. Authors
      // only, like the ids themselves. A failed Library read answers null
      // (the screen says the evidence could not be loaded) rather than
      // failing the drill itself.
      // And whether this gym marked its drill for this reference safe to do at
      // home (lane HOME-1): null when the gym has no drill for it. Authors only;
      // families see only the marked drills, never the mark itself. A failed
      // read answers null (the page then offers no toggle) rather than failing
      // the drill, as for the grounding evidence below.
      const [lifecycles, floorTested, homeSafe, groundingEvidence] = await Promise.all([
        listReferenceLifecycles(principal.organizationId, [drillId]),
        listFloorValidations(principal.organizationId, [drillId]),
        readReferenceHomeSafe(principal.organizationId, drillId).catch((error: unknown) => {
          const code = (error as { code?: unknown } | null)?.code;
          console.error({ event: 'drill-home-safe-read-failed', drill_id: drillId, ...(typeof code === 'string' ? { code } : {}) });
          return null;
        }),
        resolveDrillGroundingEvidence(
          principal.organizationId,
          'grounding_claim_ids' in detail ? detail.grounding_claim_ids ?? [] : [],
        ).catch((error: unknown) => {
          const code = (error as { code?: unknown } | null)?.code;
          console.error({ event: 'drill-grounding-evidence-read-failed', drill_id: drillId, ...(typeof code === 'string' ? { code } : {}) });
          return null;
        }),
      ]);
      return NextResponse.json({
        drill: detail,
        lifecycle: lifecycles[drillId] ?? null,
        floor_tested: floorTested[drillId] ?? null,
        home_safe: homeSafe,
        grounding_evidence: groundingEvidence,
      });
    }

    if (!isAuthor) {
      // The filters below are planning axes -- discipline, category, difficulty
      // and the three skill parameters -- expressed in taxonomy the athlete
      // projection does not carry. Filtering by values the caller can never see
      // would be a parameter that cannot be used correctly, so this list
      // ignores them and returns the gym's adopted set, which is small by
      // construction.
      //
      // One parameter IS honoured here (lane HOME-1, CAP-L-014): home_safe=1
      // narrows the set to the drills the gym's coaches marked safe to do at
      // home -- the Parent Hub's home list. Same projection, fewer drills. Any
      // other value, or a second value, is refused rather than ignored: a typo
      // answered with the whole library would put drills nobody marked on that
      // list. (A drill_id read above is one drill's detail and does not read it.)
      const homeSafe = searchParams.getAll('home_safe');
      if (homeSafe.length > 1 || (homeSafe.length === 1 && homeSafe[0] !== '1')) {
        throw new Error('Unsupported home_safe: send home_safe=1 or leave it out');
      }
      const drills = homeSafe.length === 1
        ? await listAthleteDrillLibrary(principal.organizationId, { homeSafeOnly: true })
        : await listAthleteDrillLibrary(principal.organizationId);
      return NextResponse.json({ drills });
    }

    const drills = await listDrillLibrary(principal.organizationId, {
      discipline: searchParams.get('discipline') ?? undefined,
      category: searchParams.get('category') ?? undefined,
      difficulty: searchParams.get('difficulty') ?? undefined,
      skillId: searchParams.get('skill_id') ?? undefined,
      relatedSkillId: searchParams.get('related_skill_id') ?? undefined,
      familyId: searchParams.get('family_id') ?? undefined,
    });
    // Keyed by reference drill id, beside the list rather than inside each row,
    // so the row shape every existing consumer reads is unchanged.
    const [lifecycle, floorTested] = await Promise.all([
      listReferenceLifecycles(principal.organizationId),
      listFloorValidations(principal.organizationId),
    ]);
    return NextResponse.json({ drills, lifecycle, floor_tested: floorTested });
  } catch (error) {
    return jsonError(error);
  }
}

// WHO MAY EDIT A LIBRARY DRILL (OD-2026-11-19-005, OW25-51; Overwatch ruling
// 2026-11-19): a coach or organization admin of THIS gym ('admin' is the legacy
// row name for organization_admin, roleAlias.ts:17-24) -- the same author list
// as /api/pilot/drills, held identical there and here by
// coachingContentAccess.test.ts. The platform owner is refused: a gym's drills
// are the gym's content, and gym content is never written by the platform owner
// (contentImport/actor.ts:31-38). Every other role is refused. Another gym's
// drill reads as not found, because the edit looks the drill up by
// principal.organizationId and no other.
const DRILL_AUTHOR_ROLES = ['coach', 'organization_admin', 'admin'] as const;

// Edits one library drill: the body names the version being edited (drill_id,
// which must still be the current version) and only the fields that change.
// The edit is written as the drill's next version (drillLibraryEdit.ts); the
// response names it.
export async function PATCH(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...DRILL_AUTHOR_ROLES]);

    const body = await request.json().catch(() => null);
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new Error('Request body must be a JSON object');
    }

    const result = await editLibraryDrill({
      organizationId: principal.organizationId,
      request: parseDrillLibraryEdit(body as Record<string, unknown>),
      actorAccountId: principal.accountId,
      actorRole: principal.role,
    });
    return NextResponse.json({ ok: true, organization_id: principal.organizationId, ...result });
  } catch (error) {
    return jsonError(error);
  }
}
