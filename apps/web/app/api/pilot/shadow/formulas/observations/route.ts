import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import {
  CONTACT_OBSERVATION_KINDS,
  flagContactWithoutClearance,
  isContactObservation,
} from '@/src/server/pilot/contactClearanceGate';
import { entryCapWarnings, readCapForEntry } from '@/src/server/pilot/athleteContactCaps';
import { flagContactDuringHold } from '@/src/server/pilot/trainingHolds';
import {
  autoCalculateForObservationContext,
  canTriggerStoredCalculation,
} from '@/src/server/pilot/formulas/autoCalculation';
import {
  deterministicKey,
} from '@/src/server/pilot/formulas/identity';
import {
  PAIN_REPORT_KIND,
  PainReportAlertIncompleteError,
  alertCoachToPainReport,
  isPainReport,
} from '@/src/server/pilot/formulas/painReportAlert';
import { normalizePainNote } from '@/src/server/pilot/painReportNotes';
import {
  FormulaRepositoryError,
  SPARRING_CONTEXT_PREFIX,
  listRecentSparringEntries,
  saveFormulaObservation,
} from '@/src/server/pilot/formulas/repository';
import {
  recalculateForSupersededObservation,
} from '@/src/server/pilot/formulas/runner';
import {
  CHECK_IN_CONTEXT_PREFIX,
  FORMULA_UNITS,
  OBSERVATION_KINDS,
  type FormulaUnit,
  type ObservationKind,
} from '@/src/server/pilot/formulas/types';
import { queryOne } from '@/src/server/pilot/db';
import {
  BODY_MASS_ABOVE_ZERO_MESSAGE,
  BODY_MASS_AT_OR_BELOW_ZERO_CODE,
  bodyWeightAtOrBelowZero,
} from '@/src/server/pilot/athleteBodyMass';
import { isMinor } from '@/src/lib/minorAge';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { assertNoMedicalRestriction, gymDayOf, medicalRestrictionNote } from '@/src/server/pilot/medicalRestrictions';
import {
  hiddenNotFound,
  jsonError,
  parseSafeLimit,
  requirePrincipal,
} from '@/src/server/pilot/http';
import { assertShadowRuntimeReadiness } from '@/src/server/pilot/shadowReadiness';

export const runtime = 'nodejs';

const observationKinds = new Set<string>(OBSERVATION_KINDS);
const formulaUnits = new Set<string>(FORMULA_UNITS);

interface ObservationRequestBody {
  athleteId?: unknown;
  contextId?: unknown;
  kind?: unknown;
  value?: unknown;
  unit?: unknown;
  dimensions?: unknown;
  observedAt?: unknown;
  idempotencyKey?: unknown;
  supersedesObservationId?: unknown;
  /** DR-25: the athlete's optional note on their own pain report. Not stored with the observation. */
  note?: unknown;
}

function boundedString(value: unknown, maximum: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maximum;
}

function normalizeDimensions(
  value: unknown,
): Readonly<Record<string, string | number | boolean | null>> | null {
  if (value === undefined) return Object.freeze({});
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const entries = Object.entries(value);
  if (entries.length > 50) return null;
  const normalized: Record<string, string | number | boolean | null> = {};
  for (const [key, item] of entries) {
    if (
      !key.trim()
      || key.length > 120
      || (
        item !== null
        && typeof item !== 'string'
        && typeof item !== 'number'
        && typeof item !== 'boolean'
      )
      || (typeof item === 'string' && item.length > 300)
      || (typeof item === 'number' && !Number.isFinite(item))
    ) {
      return null;
    }
    normalized[key] = item as string | number | boolean | null;
  }
  return Object.freeze(normalized);
}

function invalidObservation(message: string) {
  return NextResponse.json({ ok: false, error: message }, { status: 400 });
}

/* THE ADULT'S SPARRING PARTNER NOTE (SPAR-3 PR b, 22F-F2; OVERWATCH GO A on
   #2596). An adult athlete may say who they sparred with, as free text on
   their own sparring entry: no roster is read and no athlete id is stored, so
   the page names nobody to them (the roster can include minors).
   - WHO WRITES IT: an athlete, on their own record, whose stored date of
     birth says 18 or over today. An unknown or unreadable date counts as a
     minor (OD-2026-10-04-010), as the adults-only assessments route does.
     Anyone else gets 403 and nothing is stored.
   - WHAT IT IS: value 1 and unit text_present_0_1 (the recovery note's
     presence marker), the trimmed name in `dimensions.partner`, 1 to 80
     characters, and nothing else; on a sparring entry's own context; never a
     correction of anything and never corrected.
   - WHO READS IT: the GET below, as today (the athlete themself and their
     gym's staff). No formula reads it (repository.ts
     NEVER_FORMULA_INPUT_KINDS), so it never enters a result's provenance,
     which the results GET returns to a linked parent. */
const PARTNER_NOTE_KIND = 'sparring_partner_note';
const PARTNER_NOTE_MAX = 80;

/** True only for a live athlete row in this gym whose stored date of birth says 18 or over today. */
async function isAdultHere(organizationId: string, athleteId: string): Promise<boolean> {
  const row = await queryOne<{ dob: string | null }>(
    `select to_char(dob, 'YYYY-MM-DD') as dob
       from pilot.athletes
      where organization_id = $1 and athlete_id = $2 and deleted_at is null`,
    [organizationId, athleteId],
  );
  return row !== null && row !== undefined && !isMinor(row.dob, new Date());
}

/** May this principal write a partner note on this athlete's record: an adult athlete, on their own. */
async function partnerNoteAllowed(principal: PilotPrincipal, athleteId: string): Promise<boolean> {
  if (principal.role !== 'athlete' || !principal.athleteId || principal.athleteId !== athleteId) return false;
  return isAdultHere(principal.organizationId, athleteId);
}

/** The note's one dimension, trimmed; null when the observation is not a well-formed partner note. */
function partnerNoteDimensions(
  body: ObservationRequestBody,
  dimensions: Readonly<Record<string, string | number | boolean | null>>,
): Readonly<{ partner: string }> | null {
  const keys = Object.keys(dimensions);
  const partner = typeof dimensions.partner === 'string' ? dimensions.partner.trim() : '';
  if (
    body.value !== 1
    || body.unit !== 'text_present_0_1'
    || keys.length !== 1
    || keys[0] !== 'partner'
    || partner.length < 1
    || partner.length > PARTNER_NOTE_MAX
    || body.supersedesObservationId != null
    || typeof body.contextId !== 'string'
    || !body.contextId.trim().startsWith(SPARRING_CONTEXT_PREFIX)
  ) {
    return null;
  }
  return Object.freeze({ partner });
}

/** The answer to a POST that failed: the same mapping for every throw. */
function observationErrorResponse(error: unknown) {
  if (error instanceof FormulaRepositoryError) {
    if (error.code === 'OBSERVATION_NOT_FOUND') {
      // The answer is the same for an unknown id and another athlete's; the
      // store's reason stays in the server log (audit F-09).
      console.warn('[formula-observations] correction refused', { reason: error.message });
      return hiddenNotFound();
    }
    if (
      error.code === 'IDEMPOTENCY_CONFLICT'
      || error.code === 'SUPERSEDED_OBSERVATION'
    ) {
      return NextResponse.json(
        { ok: false, error: 'Formula observation conflicts with an immutable record.' },
        { status: 409 },
      );
    }
  }
  return jsonError(error);
}

/**
 * OBS-1, 19A-F2: the answer to a request that failed AFTER the coach's pain
 * alert was stored -- a later write of the alert, or the observation's save.
 * The failure's own status and error, and what WAS stored: the coach has the
 * report, the observation is not saved. A retry of the same report raises no
 * second alert (19A-F1) and completes the rest.
 */
async function coachAlertedButNotSavedResponse(error: unknown, severity: string | undefined) {
  const failed = observationErrorResponse(error);
  const answer = (await failed.json().catch(() => ({}))) as Record<string, unknown>;
  return NextResponse.json({
    ...answer,
    ok: false,
    painReport: { coachNotified: true, severity, observationSaved: false },
  }, { status: failed.status });
}

/**
 * OBS-1, 19A-F10 (Overwatch's technical ruling, 2026-12-10): a calculation
 * that fails AFTER the observation committed is never a request error and
 * never silent. The answer is the stored observation with this sentence, the
 * failed step's count is null (unknown, not zero), and the failure is logged
 * here. No names, notes or values in the log: the step, the stored
 * observation's id and the error's first line.
 */
type CalculationStep = 'recalculation' | 'auto_calculation';

// One sentence per step that failed, so the answer never says more failed
// than did (first reviewer, finding 4): a correction whose recalculation
// failed may still have calculated what it completes.
const CALCULATION_FAILED_SENTENCES: Record<CalculationStep, string> = {
  recalculation: 'Results it corrects were not recalculated.',
  auto_calculation: 'Its calculations did not run.',
};

function calculationFailedMessage(steps: readonly CalculationStep[]): string {
  return ['The entry saved.', ...steps.map((step) => CALCULATION_FAILED_SENTENCES[step])].join(' ');
}

function logCalculationFailure(step: CalculationStep, observationId: string, error: unknown) {
  console.error('[formula-observations] calculation after save failed', {
    step,
    observationId,
    error: error instanceof Error ? error.message.split('\n')[0] : String(error),
  });
}

/**
 * The sparring page's "Fix a number": one athlete's recent entries, so a
 * mistyped count can be corrected through POST below (supersedesObservationId)
 * without anybody assembling observation ids by hand.
 *
 * Same two gates as POST, in the same order. The answer is an ENUMERATED
 * projection of the punch counts and working minutes, and the adult's own
 * sparring partner note (listRecentSparringEntries; SPAR-3 PR b): no body
 * weight, no recovery or pain notes, no source reference. The reader is the
 * athlete themself or their gym's staff, never a parent (requireRole).
 */
export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['athlete', 'coach', 'organization_admin', 'admin']);

    const athleteId = request.nextUrl.searchParams.get('athlete_id');
    const limit = parseSafeLimit(request.nextUrl.searchParams.get('limit'), 5, 20);
    if (!boundedString(athleteId, 300) || limit === null) {
      return invalidObservation('Sparring entry query is invalid.');
    }

    await assertActorCanAccessAthlete(principal, athleteId);
    await assertShadowRuntimeReadiness({ requiredTables: ['shadow_formula_observations'] });

    const entries = await listRecentSparringEntries({
      organizationId: principal.organizationId,
      athleteId,
      limit,
    });
    return NextResponse.json({
      ok: true,
      // Whether the sparring page offers "Who you sparred with": true only
      // for an adult athlete reading their own entries (SPAR-3 PR b).
      partner_note_allowed: await partnerNoteAllowed(principal, athleteId),
      entries: entries.map((entry) => ({
        contextId: entry.contextId,
        observedAt: entry.observedAt,
        observations: entry.observations.map((observation) => ({
          observationId: observation.observationId,
          kind: observation.kind,
          value: observation.value,
          unit: observation.unit,
          dimensions: observation.dimensions ?? {},
          observedAt: observation.observedAt,
        })),
      })),
    });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['athlete', 'coach', 'organization_admin', 'admin']);

    const body = (await request.json().catch(() => ({}))) as ObservationRequestBody;
    if (
      !boundedString(body.athleteId, 300)
      || !boundedString(body.contextId, 300)
      || !boundedString(body.idempotencyKey, 300)
      || !boundedString(body.observedAt, 80)
      || !Number.isFinite(Date.parse(body.observedAt))
      || typeof body.kind !== 'string'
      || !observationKinds.has(body.kind)
      || typeof body.unit !== 'string'
      || !formulaUnits.has(body.unit)
      || (
        body.value !== null
        && (typeof body.value !== 'number' || !Number.isFinite(body.value))
      )
      || (
        body.supersedesObservationId != null
        && !boundedString(body.supersedesObservationId, 300)
      )
    ) {
      return invalidObservation('Formula observation payload is invalid.');
    }
    // BODYMASS-1, 19A-F4: a weight of 0 or below was stored here, left out of
    // the flag and of the correction list, so it could never be fixed. It is
    // refused before anything is read or stored. Only that: any other weight
    // is accepted as before and stays correctable (Overwatch Q1 A on #2725).
    if (body.kind === 'body_weight' && bodyWeightAtOrBelowZero(body.value)) {
      return NextResponse.json(
        { ok: false, error: BODY_MASS_ABOVE_ZERO_MESSAGE, code: BODY_MASS_AT_OR_BELOW_ZERO_CODE },
        { status: 400 },
      );
    }
    const normalized = normalizeDimensions(body.dimensions);
    if (!normalized) {
      return invalidObservation('Formula observation dimensions are invalid.');
    }
    const isPartnerNote = body.kind === PARTNER_NOTE_KIND;
    const partnerDimensions = isPartnerNote ? partnerNoteDimensions(body, normalized) : null;
    if (isPartnerNote && !partnerDimensions) {
      return invalidObservation(
        `A sparring partner note is a name of 1 to ${PARTNER_NOTE_MAX} characters on a new sparring entry.`,
      );
    }
    const dimensions = partnerDimensions ?? normalized;
    // DR-25 (Jason 2026-11-23, DR-25 A, to be recorded). The note is the
    // athlete's own, on their own pain report only (Overwatch GO on #2133):
    // trimmed, at most PAIN_NOTE_MAX characters, and never stored with the
    // observation -- it goes to the pain report's near miss alone.
    const note = normalizePainNote(body.note);
    if (note === 'invalid') {
      return invalidObservation('Pain report note is invalid.');
    }
    if (
      note !== null
      && (principal.role !== 'athlete' || body.kind !== PAIN_REPORT_KIND || !isPainReport(body.kind, body.value as number | null))
    ) {
      return invalidObservation("Only an athlete's own pain report carries a note.");
    }

    await assertActorCanAccessAthlete(principal, body.athleteId);
    if (isPartnerNote && !(await partnerNoteAllowed(principal, body.athleteId))) {
      return NextResponse.json(
        { ok: false, error: 'Only an adult athlete names a sparring partner, on their own log.' },
        { status: 403 },
      );
    }
    // A weight is corrected only through correctBodyMass (athlete or their
    // coach, a 7-day window, audited; Jason 2026-10-04). Superseding one here
    // -- or superseding something with a weight -- would skip all of that.
    // A check-in answer (personal baseline, MVP-09) is written by the check-in
    // only, and check-ins are never edited: a number posted or corrected here
    // would let the baseline drift from what the athlete answered (lane L50).
    const checkInAnswerRefused = () => NextResponse.json(
      { ok: false, error: 'Check-in answers are recorded by the check-in itself.' },
      { status: 409 },
    );
    if (body.kind === 'numeric' && body.contextId.trim().startsWith(CHECK_IN_CONTEXT_PREFIX)) {
      return checkInAnswerRefused();
    }
    if (body.supersedesObservationId != null) {
      // Read in this athlete's scope only (audit F-09): an id outside it finds
      // no row here, so none of the answers below can describe it, and it goes
      // on to the store's one 404 exactly as an unknown id does.
      const replaced = body.kind === 'body_weight'
        ? { observation_kind: 'body_weight', context_id: '' }
        : await queryOne<{ observation_kind: string; context_id: string }>(
          `select observation_kind, context_id from pilot.shadow_formula_observations
           where organization_id = $1 and observation_id = $2 and athlete_id = $3`,
          [principal.organizationId, body.supersedesObservationId.trim(), body.athleteId],
        );
      // A partner note is never replaced (nor replaces anything, above): a
      // correction re-runs the calculations its old observation fed, and a
      // partner note must never be swapped into one.
      if (replaced?.observation_kind === PARTNER_NOTE_KIND) {
        return NextResponse.json(
          { ok: false, error: 'A sparring partner note is not corrected.' },
          { status: 409 },
        );
      }
      if (replaced?.observation_kind === 'body_weight') {
        return NextResponse.json(
          { ok: false, error: 'Body mass is corrected from the check-in or the coach\'s body mass panel.' },
          { status: 409 },
        );
      }
      if (
        replaced?.observation_kind === 'numeric'
        && replaced.context_id.startsWith(CHECK_IN_CONTEXT_PREFIX)
      ) {
        return checkInAnswerRefused();
      }
    }
    await assertShadowRuntimeReadiness({
      requiredTables: [
        'shadow_formula_observations',
        'shadow_formula_results',
        'shadow_formula_baseline_snapshots',
      ],
    });

    // USA Boxing medical restriction (lane P22b; Overwatch Q2 B). This is the
    // athlete's Deep-Track sparring log; its contact scale is 0-3 (None, Light,
    // Moderate, Heavy -- app/athlete/dashboard/sparring/page.tsx), not the
    // contact ladder, and it has no rung that means "below sparring". So for a
    // restricted member any contact_level, contact_rounds or punch_absorbed
    // above 0 is refused on the observation's gym day; 0 ("none") and every
    // other kind still save. A correction is refused only when it RAISES the
    // value it replaces (Overwatch, P22b step 1 (2)); lowering or keeping it
    // saves -- but only on the replaced entry's own gym day: a correction
    // stores the NEW observedAt, so one that moves contact onto another day
    // is a new entry for that day and is gated. Runs after the role and
    // athlete checks above, and before anything is stored or flagged.
    const contactValue = body.value as number | null;
    const observedDay = (CONTACT_OBSERVATION_KINDS as readonly string[]).includes(body.kind)
      ? gymDayOf(body.observedAt)
      : null;
    if (observedDay && isContactObservation(body.kind, contactValue)) {
      let raises = true;
      if (body.supersedesObservationId != null) {
        const prior = await queryOne<{ observation_kind: string; numeric_value: string | number | null; observed_at: string | Date }>(
          `select observation_kind, numeric_value, observed_at from pilot.shadow_formula_observations
           where organization_id = $1 and observation_id = $2 and athlete_id = $3`,
          [principal.organizationId, body.supersedesObservationId.trim(), body.athleteId],
        );
        if (
          prior
          && prior.observation_kind === body.kind
          && prior.numeric_value !== null
          && (contactValue as number) <= Number(prior.numeric_value)
          && gymDayOf(prior.observed_at) === observedDay
        ) {
          raises = false;
        }
      }
      if (raises) {
        await assertNoMedicalRestriction({
          organizationId: principal.organizationId,
          athleteId: body.athleteId,
          entryDay: observedDay,
        });
      }
    }
    const restrictionNote = observedDay
      ? await medicalRestrictionNote({
          organizationId: principal.organizationId,
          athleteId: body.athleteId,
          entryDay: observedDay,
        })
      : null;

    // Runs BEFORE the observation is stored, so a failure here aborts the whole
    // request rather than quietly persisting contact nobody was alerted to. The
    // observation write below is idempotency-keyed, so a retry is safe. See
    // contactClearanceGate.ts for why this flags rather than refuses.
    const clearance = await flagContactWithoutClearance({
      organizationId: principal.organizationId,
      athleteId: body.athleteId,
      kind: body.kind,
      value: body.value as number | null,
      actorAccountId: principal.accountId,
      actorRole: principal.role,
      contextId: body.contextId.trim(),
      observedAt: new Date(body.observedAt).toISOString(),
    });

    // #82 REGRESS: same ordering, same doctrine -- contact logged while a
    // hold covering contact is active raises a near miss (auto-escalated)
    // rather than refusing the record. Runs before the store so a failure
    // aborts loudly instead of persisting contact nobody was alerted to.
    // SPAR-2 20H-F6: its answer is kept, so whoever logged this is told.
    const hold = await flagContactDuringHold({
      organizationId: principal.organizationId,
      athleteId: body.athleteId,
      kind: body.kind,
      value: body.value as number | null,
      actorAccountId: principal.accountId,
      actorRole: principal.role,
      contextId: body.contextId.trim(),
      observedAt: new Date(body.observedAt).toISOString(),
    });

    // Same ordering and the same reason as the clearance gate above: a stored
    // pain report nobody was told about is worse than a request that fails
    // loudly, so the coach-visible record is written first.
    let painAlert: Awaited<ReturnType<typeof alertCoachToPainReport>>;
    try {
      painAlert = await alertCoachToPainReport({
        organizationId: principal.organizationId,
        athleteId: body.athleteId,
        kind: body.kind,
        value: body.value as number | null,
        dimensions,
        actorAccountId: principal.accountId,
        actorRole: principal.role,
        contextId: body.contextId.trim(),
        observedAt: new Date(body.observedAt).toISOString(),
        note,
        requestKey: body.idempotencyKey.trim(),
      });
    } catch (error) {
      if (!(error instanceof PainReportAlertIncompleteError)) throw error;
      return coachAlertedButNotSavedResponse(error.cause, error.severity);
    }

    const sourceType = principal.role === 'athlete'
      ? 'manual'
      : principal.role === 'coach'
        ? 'coach_tag'
        : 'imported';
    // OBS-1, 19A-F2: past this point the coach may already have this pain
    // report, so a failed save answers what WAS stored -- the alert -- with
    // its error and status, instead of a bare error the athlete reads as
    // "nothing reached anyone". A retry raises no second alert (19A-F1).
    let observation: Awaited<ReturnType<typeof saveFormulaObservation>>;
    try {
      observation = await saveFormulaObservation({
        organizationId: principal.organizationId,
        athleteId: body.athleteId,
        contextId: body.contextId.trim(),
        kind: body.kind as ObservationKind,
        value: body.value as number | null,
        unit: body.unit as FormulaUnit,
        dimensions,
        observedAt: new Date(body.observedAt).toISOString(),
        source: {
          type: sourceType,
          quality: 'moderate',
          referenceId: deterministicKey('formula-api-source', {
            organizationId: principal.organizationId,
            accountId: principal.accountId,
            idempotencyKey: body.idempotencyKey,
          }),
          qualityNotes: 'Authenticated fallback input; not sensor-verified.',
        },
        idempotencyKey: body.idempotencyKey.trim(),
        supersedesObservationId: body.supersedesObservationId?.trim() ?? null,
        createdByAccountId: principal.accountId,
      });
    } catch (error) {
      if (!painAlert.raised) throw error;
      return coachAlertedButNotSavedResponse(error, painAlert.severity);
    }
    const failedSteps: CalculationStep[] = [];

    // A correction re-runs the calculations the replaced observation was
    // actually used in, which knows more than re-detecting the context can:
    // it carries the parameters and policyVersion each original ran under.
    // Auto-detection below runs as well (see there); a set both reach is the
    // same calculationKey, so the same row.
    let recalculatedResultCount: number | null = 0;
    if (observation.supersedesObservationId) {
      try {
        recalculatedResultCount = (await recalculateForSupersededObservation({
          organizationId: principal.organizationId,
          athleteId: body.athleteId,
          supersededObservationId: observation.supersedesObservationId,
          replacementObservationId: observation.observationId,
        })).length;
      } catch (error) {
        recalculatedResultCount = null;
        failedSteps.push('recalculation');
        logCalculationFailure('recalculation', observation.observationId, error);
      }
    }

    // Runs AFTER the store, and must: the detector reads this context back out
    // of the database, so the observation this request just wrote has to be
    // visible to the calculation it may have completed.
    //
    // The role check now admits athletes, by owner decision 2026-08-27.
    // canTriggerStoredCalculation owns the reasoning; the short version is
    // that the manual "run this formula" route (results/route.ts:99) still
    // refuses them, because there a caller NAMES the formula and the
    // observation ids, whereas here the formulas are whatever the stored
    // context deterministically satisfies. An athlete can cause a calculation
    // about themselves and still cannot choose which one.
    //
    // assertActorCanAccessAthlete has already run above, and refuses an
    // athlete reaching any athlete_id but their own -- so this cannot become a
    // path to another boxer's record.
    // A CORRECTION THAT COMPLETES A SET STILL HAS TO CALCULATE. Recalculation
    // above only finds formulas the REPLACED observation was already used in.
    // When a correction is what makes the context satisfy a formula's input
    // set in the first place -- replacing a wrong-unit punch_absorbed, say -- there is
    // no prior result to re-run, `recalculated` comes back empty, and treating
    // "this superseded something" as a blanket skip meant the newly valid set
    // was never calculated at all.
    // Running both is safe rather than merely tolerable: calculationKey is a
    // sha256 over formula identity and scope, persisted under
    // `on conflict (organization_id, calculation_key) do nothing`, so a
    // duplicate computation cannot become a duplicate row.
    //
    // DETECTION NOW ALSO RUNS AFTER A CORRECTION THAT RE-RAN SOMETHING (lane
    // L50). Filling a blank "Whole session" box re-runs data completeness
    // (MVP-10, which counted the blank) AND newly satisfies MVP-02/04/05,
    // which never ran on the blank -- skipping detection whenever
    // recalculation found work left those uncomputed. Detection is
    // idempotent by calculationKey, so a set recalculation already re-ran
    // comes back as the same row.
    let autoCalculatedResultCount: number | null = 0;
    if (canTriggerStoredCalculation(principal.role)) {
      try {
        autoCalculatedResultCount = (await autoCalculateForObservationContext({
          organizationId: principal.organizationId,
          athleteId: body.athleteId,
          contextId: body.contextId.trim(),
        })).length;
      } catch (error) {
        autoCalculatedResultCount = null;
        failedSteps.push('auto_calculation');
        logCalculationFailure('auto_calculation', observation.observationId, error);
      }
    }

    // The coach-set sparring cap (OD-2026-10-04-004: warn, never block), read
    // after the save and only described: neither call throws. On the entry's
    // contact level (a 0 is no contact: nothing to check) and on punches taken,
    // which are contact whatever the level says or if it was left out. STAFF ONLY:
    // the cap is a staff-only field (privacyTiers.ts, athlete_contact_caps), so
    // an athlete's own save reads no cap. The answer carries the warnings alone
    // -- never the cap row, its note or who set it. The log has no ladder stage
    // and no sparring type, and its 0-3 level is not turned into either.
    const contactRecorded = isContactObservation(observation.kind, observation.value);
    const askCap = (body.kind === 'contact_level' && body.value !== 0) || (body.kind === 'punch_absorbed' && contactRecorded);
    const capWarnings = askCap && principal.role !== 'athlete'
      ? entryCapWarnings(
          await readCapForEntry(principal, body.athleteId),
          {
            contactStage: null,
            sparringType: null,
            contactRecorded,
            sparringDay: gymDayOf(body.observedAt),
          },
          null,
        )
      : null;

    return NextResponse.json({
      ok: true,
      observation,
      recalculatedResultCount,
      autoCalculatedResultCount,
      ...(failedSteps.length > 0
        ? { calculation: { failed: true, steps: failedSteps, message: calculationFailedMessage(failedSteps) } }
        : {}),
      // Surfaced rather than silent: whoever logged this should know a review
      // was raised, and the sparring page displays this back to them.
      ...(clearance.flagged
        ? {
            safetyReview: {
              raised: true,
              reason: 'contact_without_medical_clearance',
              medicalStatus: clearance.medicalStatus,
              severity: clearance.severity,
              // What earns clearance, not just that a review was raised --
              // the "teaching moment" doctrine (owner principle, 2026-08-03).
              lesson: clearance.lesson,
            },
          }
        : {}),
      // SPAR-2 20H-F6: contact during a hold that covers contact went for
      // review (the near miss above). The logger is told, as for clearance.
      // Only the scope the athlete's own hold banner already shows goes back:
      // never the hold id, its reason or anything medical.
      ...(hold.flagged
        ? { holdReview: { raised: true, reason: 'contact_during_training_hold', scope: hold.scope } }
        : {}),
      // P22b (Q8): a contact entry that saved for a restricted member (0, or a
      // correction that did not raise) says why sparring is held back.
      ...(restrictionNote ? { medical_restriction_note: restrictionNote } : {}),
      ...(capWarnings ? { cap_check: { warnings: capWarnings } } : {}),
      // The athlete who reported the pain is told, in the same response, that
      // it reached a coach -- so the workspace never has to guess.
      ...(painAlert.raised
        ? {
            painReport: {
              coachNotified: true,
              severity: painAlert.severity,
            },
          }
        : {}),
    });
  } catch (error) {
    return observationErrorResponse(error);
  }
}
