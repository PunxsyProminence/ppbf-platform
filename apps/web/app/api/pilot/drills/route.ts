import { NextResponse, type NextRequest } from 'next/server';

import { requireRole } from '@/src/server/pilot/access';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { COACHING_CONTENT_READER_ROLES } from '@/src/server/pilot/coachingContentAccess';
import { setDrillHomeSafe } from '@/src/server/pilot/drillHomeSafeMarks';
import { reinstateDrillVersion } from '@/src/server/pilot/drillVersioning';
import {
  DRILL_DIFFICULTIES,
  DrillNameTakenError,
  DrillRestoreRefusedError,
  assertDrillMeetsCueRule,
  createDrill,
  getDrill,
  isDrillDifficulty,
  listDrills,
  updateDrill,
  type DrillDifficulty,
  type DrillLibraryResponse,
  type PilotDrill,
} from '@/src/server/pilot/drills';
import { ConflictError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

// Who may read is no longer decided here. A drill is gym-wide coaching content
// and holds no athlete data; the same is true of the v3 drill library and the
// cue library, which used to answer this question differently. One owner
// decision now covers all three -- see coachingContentAccess.ts.
//
// What changed for THIS route: the board is still excluded, for the reason
// this file already gave. The platform owner is no longer excluded. The
// rationale that excluded it -- "a gym's drills are the gym's" -- was answered
// rather than overruled: the read below is reached only through
// principal.organizationId, so an Omega read IS the gym's, one gym at a time.

// Coaches and admins are the people who know the drills, so they are the ones
// who write them.
const DRILL_AUTHOR_ROLES = ['coach', 'organization_admin', 'admin'] as const;

const MAX_CUES = 12;

// A reinstate brings back an earlier version's content as it was, so it carries
// no edit of its own and does not retire or restore (#1470).
const FIELDS_NOT_WITH_REINSTATE = ['name', 'category', 'focus', 'cues', 'difficulty', 'active'] as const;

// The home-safe mark (lane HOME-1, CAP-L-014) is its own request for the same
// reason: it is the gym's choice about the drill, not an edit of it, and a
// request carrying both would be half-applied if either part were refused.
const FIELDS_NOT_WITH_HOME_SAFE = [...FIELDS_NOT_WITH_REINSTATE, 'reinstate'] as const;

/**
 * One operational drill with its promotion pointer removed, for athlete reads.
 *
 * Built by naming the keys that stay rather than deleting the one that goes:
 * a delete-list is a list somebody has to remember to extend, and the next
 * provenance-shaped column added to PilotDrill would ship to athletes by
 * default. This fails closed instead -- a new field reaches an athlete only
 * when it is written here on purpose. Typed as Omit<PilotDrill, ...> so the
 * compiler still checks every key against the real row shape.
 */
function withoutPromotionPointer(drill: PilotDrill): Omit<PilotDrill, 'reference_drill_id'> {
  return {
    organization_id: drill.organization_id,
    drill_id: drill.drill_id,
    name: drill.name,
    category: drill.category,
    focus: drill.focus,
    cues: drill.cues,
    difficulty: drill.difficulty,
    active: drill.active,
    created_at: drill.created_at,
    updated_at: drill.updated_at,
  };
}

function requireText(raw: unknown, field: string): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error(`Missing ${field}`);
  }
  return raw.trim();
}

function optionalText(raw: unknown, field: string): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  return requireText(raw, field);
}

// Blank lines are dropped rather than stored: a cue nobody wrote is not a cue,
// and a reader that rendered it would be drawing an empty line of coaching copy.
function parseCues(raw: unknown): string[] | undefined {
  if (raw === undefined) {
    return undefined;
  }

  if (!Array.isArray(raw) || raw.some((cue) => typeof cue !== 'string')) {
    throw new Error('Unsupported cues');
  }

  const cues = (raw as string[]).map((cue) => cue.trim()).filter((cue) => cue.length > 0);
  if (cues.length > MAX_CUES) {
    throw new Error(`Unsupported cues: at most ${MAX_CUES}`);
  }

  return cues;
}

function parseDifficulty(raw: unknown): DrillDifficulty | undefined {
  if (raw === undefined || raw === null || raw === '') {
    return undefined;
  }

  if (!isDrillDifficulty(raw)) {
    throw new Error(`Unsupported difficulty: one of ${DRILL_DIFFICULTIES.join(', ')}`);
  }

  return raw;
}

// The unique index is the only thing that can hold one-name-per-gym, so its
// violation arrives here as a real outcome: the coach has to be told the name
// is taken so they can find the drill that already carries it.
function nameTaken(error: DrillNameTakenError): NextResponse {
  return NextResponse.json({ error: error.message }, { status: 409 });
}

/**
 * Marks the drills a new assignment would refuse for a missing cue, by asking
 * the server's own rule (assertDrillMeetsCueRule, the one assignDrill applies),
 * so the picker can say so before the coach presses Assign (UI walk U-02).
 */
async function markNeedsCue(organizationId: string, items: PilotDrill[]): Promise<DrillLibraryResponse['items']> {
  const marked: DrillLibraryResponse['items'] = [];
  for (const drill of items) {
    try {
      await assertDrillMeetsCueRule({
        organizationId,
        name: drill.name,
        category: drill.category,
        cues: drill.cues ?? [],
        referenceDrillId: drill.reference_drill_id,
      });
      marked.push(drill);
    } catch (error) {
      if (!(error instanceof ConflictError)) throw error;
      marked.push({ ...drill, needs_cue: true });
    }
  }
  return marked;
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...COACHING_CONTENT_READER_ROLES]);

    // Only the authoring roles see what has been retired; to everyone else the
    // library is what the gym teaches now.
    const includeRetired =
      request.nextUrl.searchParams.get('include_retired') === 'true'
      && DRILL_AUTHOR_ROLES.some((role) => role === principal.role);

    const items = await listDrills(principal.organizationId, { includeRetired });

    // W-D2, owner rule of 2026-09-17. reference_drill_id is the promotion
    // pointer: it names the exact pilot.drill_library row a coach adopted this
    // drill from. That is internal provenance -- it is how the gym's library was
    // assembled, not part of learning the drill -- so it does not go to an
    // athlete.
    //
    // REDACTED, NOT NULLED. Writing null here would be a lie in the shape of an
    // answer: null already means "a coach typed this drill from scratch", and an
    // athlete client cannot tell a fabricated null from a real one. Omitting the
    // key says nothing instead of saying something false.
    //
    // The athlete does not need it either, because since W-D2 the Learn surface
    // reads /api/pilot/drill-library -- the reference library itself, already
    // filtered to what the gym adopted -- rather than inferring promotion from
    // a pointer on the operational list.
    //
    // Every authorized non-athlete reader keeps the field, and the coach library
    // depends on it: /coach/drills marks a drill "From the reference library"
    // and opens its instructions through exactly this pointer. (Where a
    // reference stands in the gym -- operational, retired -- comes from the
    // drill-library route's lifecycle since W-D4C, not from this pointer.)
    if (principal.role === 'athlete') {
      return NextResponse.json({
        ok: true,
        organization_id: principal.organizationId,
        items: items.map(withoutPromotionPointer),
      });
    }

    // Typed against the shape both clients import, so renaming a key here is a
    // compile error there rather than a library that silently renders empty.
    const body: DrillLibraryResponse = {
      ok: true,
      organization_id: principal.organizationId,
      items: await markNeedsCue(principal.organizationId, items),
    };
    return NextResponse.json(body);
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...DRILL_AUTHOR_ROLES]);

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;

    const name = requireText(body.name, 'name');
    const category = requireText(body.category, 'category');
    const focus = requireText(body.focus, 'focus');
    const cues = parseCues(body.cues);
    const difficulty = parseDifficulty(body.difficulty);

    // A technique drill is refused here, before anything is written, until it
    // carries a coaching cue (OD-2026-10-06-026); conditioning is exempt.
    await assertDrillMeetsCueRule({
      organizationId: principal.organizationId,
      name,
      category,
      cues: cues ?? [],
      referenceDrillId: null,
    });

    const drill = await createDrill({
      organizationId: principal.organizationId,
      name,
      category,
      focus,
      cues,
      difficulty,
    });

    await writePilotAuditEvent({
      event_type: 'create',
      actor_account_id: principal.accountId,
      actor_role: principal.role,
      organization_id: principal.organizationId,
      entity_type: 'drill',
      entity_id: drill.drill_id,
      details: { name: drill.name, category: drill.category, difficulty: drill.difficulty },
    });

    return NextResponse.json(
      { ok: true, organization_id: principal.organizationId, drill },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof DrillNameTakenError) {
      return nameTaken(error);
    }
    return jsonError(error);
  }
}

// Edits a drill, and retires or restores one: `active: false` takes a drill out
// of the library and leaves every assignment that references it intact.
// `reinstate: true` brings back the earlier version `drill_id` names as the
// drill's newest version (drillVersioning.ts#reinstateDrillVersion).
export async function PATCH(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...DRILL_AUTHOR_ROLES]);

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;

    const drillId = requireText(body.drill_id, 'drill_id');

    // Marks or clears "safe to do at home" (drillHomeSafeMarks.ts). Same author
    // roles as every other write here; the drill is looked up in this gym only.
    if (body.home_safe !== undefined) {
      if (typeof body.home_safe !== 'boolean' || FIELDS_NOT_WITH_HOME_SAFE.some((field) => body[field] !== undefined)) {
        throw new Error('Unsupported home_safe: send drill_id and home_safe: true or false only');
      }
      const result = await setDrillHomeSafe({
        organizationId: principal.organizationId,
        drillId,
        homeSafe: body.home_safe,
      });
      // Audited only when it changed: a resend of the same value writes nothing,
      // and the trail should not show a change that did not happen.
      if (result.changed) {
        await writePilotAuditEvent({
          event_type: 'update',
          actor_account_id: principal.accountId,
          actor_role: principal.role,
          organization_id: principal.organizationId,
          entity_type: 'drill',
          entity_id: result.drill_id,
          details: { home_safe: result.home_safe },
        });
      }
      return NextResponse.json({
        ok: true,
        organization_id: principal.organizationId,
        drill_id: result.drill_id,
        home_safe: result.home_safe,
      });
    }

    if (body.reinstate !== undefined) {
      if (body.reinstate !== true || FIELDS_NOT_WITH_REINSTATE.some((field) => body[field] !== undefined)) {
        throw new Error('Unsupported reinstate: send drill_id and reinstate: true only');
      }
      const { drill, previous, source } = await reinstateDrillVersion({
        organizationId: principal.organizationId,
        drillId,
        actorAccountId: principal.accountId,
        actorRole: principal.role,
      });
      return NextResponse.json({
        ok: true,
        organization_id: principal.organizationId,
        drill,
        reinstated_from_drill_id: source.drill_id,
        previous_drill_id: previous.drill_id,
      });
    }

    if (body.active !== undefined && typeof body.active !== 'boolean') {
      throw new Error('Unsupported active');
    }

    const name = optionalText(body.name, 'name');
    const category = optionalText(body.category, 'category');
    const cues = parseCues(body.cues);
    const active = body.active as boolean | undefined;

    // THE CUE RULE ON AN EDIT (OD-2026-10-06-026). An edit that sends cues,
    // CHANGES the category, or brings a retired drill back must leave a drill
    // that is in use carrying a cue (conditioning excepted). Retiring never
    // needs one. Resending the category a drill already has, or active: true
    // on a drill that is already active, is not a change and is not judged, so
    // a client that resends the whole record is not refused for a field it did
    // not touch -- an existing cue-less drill stays exactly as it was.
    if (cues !== undefined || category !== undefined || active === true) {
      const existing = await getDrill(principal.organizationId, drillId);
      const categoryChanges = category !== undefined
        && category.trim().toLowerCase() !== existing?.category.trim().toLowerCase();
      const restoring = active === true && existing?.active === false;
      if (existing && (active ?? existing.active) && (cues !== undefined || categoryChanges || restoring)) {
        await assertDrillMeetsCueRule({
          organizationId: principal.organizationId,
          name: name ?? existing.name,
          category: category ?? existing.category,
          cues: cues ?? existing.cues,
          referenceDrillId: existing.reference_drill_id,
        });
      }
    }

    const drill = await updateDrill({
      organizationId: principal.organizationId,
      drillId,
      name,
      category,
      focus: optionalText(body.focus, 'focus'),
      cues,
      difficulty: parseDifficulty(body.difficulty),
      active,
    });

    // An update that matched no row must not read as a successful edit, or the
    // coach walks away believing a drill was retired.
    if (!drill) {
      throw new Error('Not found');
    }

    await writePilotAuditEvent({
      event_type: 'update',
      actor_account_id: principal.accountId,
      actor_role: principal.role,
      organization_id: principal.organizationId,
      entity_type: 'drill',
      entity_id: drill.drill_id,
      details: { name: drill.name, difficulty: drill.difficulty, active: drill.active },
    });

    return NextResponse.json({ ok: true, organization_id: principal.organizationId, drill });
  } catch (error) {
    if (error instanceof DrillNameTakenError) {
      return nameTaken(error);
    }
    // A restore the lifecycle refuses (W-D4C): a conflict with the drill's
    // current state, worded so the coach knows what to do instead.
    if (error instanceof DrillRestoreRefusedError) {
      return NextResponse.json({ error: error.message, code: error.reason }, { status: 409 });
    }
    // A reinstate of a drill not in this gym: the same 404 as an edit's miss.
    if (error instanceof Error && error.message === 'DRILL_NOT_FOUND') {
      return jsonError(new Error('Not found'));
    }
    return jsonError(error);
  }
}
