import { randomUUID } from 'node:crypto';

import { type ActorIdentity } from './access';
import { assertTargetAccess, type NutritionTargetRole } from './athleteNutritionTargets';
import { writePilotAuditEvent } from './audit';
import { query, withTransaction } from './db';
import { ForbiddenError, ValidationError } from './errors';
import { type DosePer, type DoseUnit, normaliseLongRoadPick } from './longRoadDoseRule';

/**
 * The dose range a COACH sets for one athlete and one Long Road row (NUTRI-2 N2-6b part 3, docs/current/NUTRI2_PLAN.md sections 2.5, 3 and 4.2;
 * migration M4, pilot.athlete_supplement_dose_ranges; the owner's "B" ruling, OD-2026-12-19-001).
 *
 * COACH-SET DATA, NEVER AN APP NUMBER. The range is the coach's call: this module does not cap it, derive it, compare it with the Long Road number or
 * check any dose against it. That check is the dose module's (N2-7), which decides what an athlete's number outside the range does; until the owner answers
 * Question 1 (warn or refuse) nothing here warns or refuses anything. With no range set the answer is null ("No dose range set: ask the coach").
 *
 * THE ROW. A pick (the Long Road row's name, 1 to 120 characters, whitespace tidied) with a low and a high, a unit and a per. All four values, or all four
 * null to CLEAR the range (the table's own checks). Low and high 0 to 100000 with at most three decimals, low not above high; unit g, mg, mmol, g_per_kg or
 * mg_per_kg; per dose or day. Bounds are typing-slip bounds, not policy. A reason (1 to 500 characters after trimming) is required to set or to clear.
 *
 * THE PICK IS NOT CHECKED AGAINST THE LONG ROAD HERE: this module has no library access (the library is read through the PR 9a information route's module), so a
 * pick that matches no Long Road row is stored as typed and can never apply. The coach screen (N2-10) must offer only Long Road names; the dose check (N2-7) matches
 * a pick to a row by whole name and says "No dose range set: ask the coach" when none matches.
 *
 * THE RANGE IN FORCE for one athlete and pick is the newest row by range_seq (never a timestamp) unless it is a clear (then none). Two picks are the SAME
 * pick when they match after normaliseLongRoadPick (Unicode-normalised, trimmed, inner spaces collapsed, lower-cased), the same way the dose check matches a pick to a
 * Long Road row (matchLongRoadPick); so "Creatine" and " creatine " cannot hold two ranges in force. Append-only: no UPDATE, no DELETE. Each write records an
 * audit event in the SAME transaction, ids and a flag only (no pick, no number, no reason: a supplement name is health data of a possibly minor athlete).
 *
 * WHO. Reading: coach, organization_admin or admin with an ACTIVE membership in this organization in one of those roles, for an athlete
 * assertActorCanAccessAthlete lets them reach (assertTargetAccess, from the targets module). SETTING: a COACH only, as the plan's role matrix has it (an
 * organization admin and admin read; PR 8's "coach only" rule for corrections). One message for every refusal. Athletes, guardians, volunteers, board and
 * platform owner get nothing from this module, and no parent path exists: a parent reads a youth's dose only through the later parent reader (plan section 3).
 */

export const DOSE_UNITS: readonly DoseUnit[] = ['g', 'mg', 'mmol', 'g_per_kg', 'mg_per_kg'];
export const DOSE_PERS: readonly DosePer[] = ['dose', 'day'];
export const PICK_MAX = 120;
export const RANGE_REASON_MAX = 500;
const RANGE_END_MAX = 100000;
const HISTORY_LIMIT = 40;

export interface DoseRangeRow {
  range_id: string;
  athlete_id: string;
  long_road_pick: string;
  /** numeric(9,3) read back as a number; all four of low, high, unit and per null = cleared. */
  range_low: number | null;
  range_high: number | null;
  unit: DoseUnit | null;
  per: DosePer | null;
  reason: string;
  set_by_account_id: string;
  set_by_role: NutritionTargetRole;
  set_at: string;
}

export interface DoseRangeInput {
  longRoadPick: string;
  rangeLow: number | null;
  rangeHigh: number | null;
  unit: DoseUnit | null;
  per: DosePer | null;
  reason: string;
}

export interface DoseRangesReading {
  /** The range in force per pick (newest first by when it was set); a pick whose newest row is a clear is not here. */
  ranges: DoseRangeRow[];
  /** Newest first, the last 40 rows of every pick. */
  history: DoseRangeRow[];
}

const FIELDS = `range_id, athlete_id, long_road_pick, range_low::float8 as range_low, range_high::float8 as range_high, unit, per, reason,
  set_by_account_id, set_by_role, set_at`;

/** The pick as stored: trimmed with inner whitespace collapsed (case kept, so the coach's own words read back as typed). */
export function tidyPick(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

export function isRangeSet(row: DoseRangeRow | null): row is DoseRangeRow {
  return row !== null && row.range_low !== null && row.range_high !== null;
}

function endError(label: string, value: number): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > RANGE_END_MAX) return `${label} must be a number from 0 to ${RANGE_END_MAX}`;
  // numeric(9,3) would ROUND a fourth decimal place: a range the coach never typed. Refuse it instead.
  if (Math.round(value * 1000) / 1000 !== value) return `${label} may have at most three decimal places`;
  return null;
}

/** The reason a dose range input is refused, or null. Pure. */
export function doseRangeShapeError(input: DoseRangeInput): string | null {
  if (typeof input.longRoadPick !== 'string') return 'long_road_pick must be text';
  const pick = tidyPick(input.longRoadPick);
  if (pick.length === 0) return 'long_road_pick is required';
  if (pick.length > PICK_MAX) return `long_road_pick must be ${PICK_MAX} characters or fewer`;
  const { rangeLow, rangeHigh, unit, per } = input;
  const clear = rangeLow === null && rangeHigh === null && unit === null && per === null;
  if (!clear) {
    if (rangeLow === null || rangeHigh === null || unit === null || per === null) {
      return 'send range_low, range_high, unit and per, or all four null to clear the range';
    }
    const low = endError('range_low', rangeLow);
    if (low) return low;
    const high = endError('range_high', rangeHigh);
    if (high) return high;
    if (rangeLow > rangeHigh) return 'range_low cannot be more than range_high';
    if (!DOSE_UNITS.includes(unit)) return `unit must be one of: ${DOSE_UNITS.join(', ')}`;
    if (!DOSE_PERS.includes(per)) return `per must be one of: ${DOSE_PERS.join(', ')}`;
  }
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (reason.length === 0) return 'a reason is required';
  if (reason.length > RANGE_REASON_MAX) return `reason must be ${RANGE_REASON_MAX} characters or fewer`;
  return null;
}

/** The range in force per pick from rows ordered newest first. A pick whose newest row is a clear has none. Pure. */
export function rangesInForce(newestFirst: readonly DoseRangeRow[]): DoseRangeRow[] {
  const seen = new Set<string>();
  const inForce: DoseRangeRow[] = [];
  for (const row of newestFirst) {
    const key = normaliseLongRoadPick(row.long_road_pick);
    if (seen.has(key)) continue;
    seen.add(key);
    if (isRangeSet(row)) inForce.push(row);
  }
  return inForce;
}

/** The ranges a coach has set for one athlete: the range in force per pick, and the recent history. Staff only. */
export async function readDoseRanges(actor: ActorIdentity, athleteId: string): Promise<DoseRangesReading> {
  await assertTargetAccess(actor, athleteId);
  // Every row of this athlete is read (no SQL limit) because the row in force is the newest PER PICK; the history is cut to 40 in memory. Bounded by write volume.
  const rows = await query<DoseRangeRow>(
    `select ${FIELDS} from pilot.athlete_supplement_dose_ranges
      where organization_id = $1 and athlete_id = $2
      order by range_seq desc`,
    [actor.organizationId, athleteId],
  );
  return { ranges: rangesInForce(rows), history: rows.slice(0, HISTORY_LIMIT) };
}

/**
 * The ranges in force for one athlete, for the dose check (NUTRI-2 N2-7 part c2). NO gate of its own: the caller has already run its route's gate
 * (the athlete's own sign-in for the athlete route, assertTargetAccess for staff). Only the range in force per pick, never the history or the reasons.
 */
export async function readDoseRangesInForce(organizationId: string, athleteId: string): Promise<DoseRangeRow[]> {
  const rows = await query<DoseRangeRow>(
    `select ${FIELDS} from pilot.athlete_supplement_dose_ranges
      where organization_id = $1 and athlete_id = $2
      order by range_seq desc`,
    [organizationId, athleteId],
  );
  return rangesInForce(rows);
}

/**
 * Records a range for one athlete and one pick (or clears it: all four values null). A COACH only. Appends; never edits a past row. The audit row is
 * written on the same transaction. Returns the row written.
 */
export async function setDoseRange(input: DoseRangeInput & { actor: ActorIdentity; athleteId: string }): Promise<DoseRangeRow> {
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  const shapeError = doseRangeShapeError({ ...input, reason });
  if (shapeError) throw new ValidationError(shapeError, 'DOSE_RANGE_INVALID');
  const role = await assertTargetAccess(input.actor, input.athleteId);
  if (role !== 'coach') throw new ForbiddenError('Only a coach can set a dose range.', 'DOSE_RANGE_COACH_ONLY');
  const rangeId = randomUUID();
  const pick = tidyPick(input.longRoadPick);
  return withTransaction(async (client) => {
    const inserted = await client.query<DoseRangeRow>(
      `insert into pilot.athlete_supplement_dose_ranges
         (organization_id, range_id, athlete_id, long_road_pick, range_low, range_high, unit, per, reason, set_by_account_id, set_by_role, set_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now())
       returning ${FIELDS}`,
      [input.actor.organizationId, rangeId, input.athleteId, pick, input.rangeLow, input.rangeHigh, input.unit, input.per, reason, input.actor.accountId, role],
    );
    const row = inserted.rows[0];
    if (!row) throw new Error('Dose range insert returned no row');
    await writePilotAuditEvent({
      event_type: 'create',
      actor_account_id: input.actor.accountId,
      actor_role: role,
      organization_id: input.actor.organizationId,
      entity_type: 'athlete_supplement_dose_range',
      entity_id: rangeId,
      details: { athlete_id: input.athleteId, cleared: input.rangeLow === null },
      shadow_mirror: false,
    }, client);
    return row;
  });
}
