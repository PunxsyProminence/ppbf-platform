import { createHash } from 'node:crypto';

import { query } from './db';
import { ConflictError, ValidationError } from './errors';

/*
 * TESTPANELS-1 (5D-F2): one press of save on a test panel carries one request key, sent again on
 * a retry after a lost reply. No key column: `pilot.assessments` is keyed on (organization_id,
 * assessment_id), so the key becomes fixed assessment ids and the insert skips a row that is
 * already there (test day does the same, testDay.ts). A returning key must match what was stored
 * or nothing is written. The ids hash the organization and the athlete in, so a key can only ever
 * find rows of this gym and this athlete; another athlete's or gym's rows are never read.
 */

export const ASSESSMENT_REQUEST_KEY_MAX = 200;

/** Absent = the old, unkeyed save. Present = 1-200 characters of text. */
export function parseOptionalRequestKey(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const key = typeof value === 'string' ? value.trim() : '';
  if (!key || key.length > ASSESSMENT_REQUEST_KEY_MAX) {
    throw new ValidationError('request_key must be 1-200 characters.', 'ASSESSMENT_REQUEST_KEY_INVALID');
  }
  return key;
}

function uuidFromHash(hex: string): string {
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * TESTPANELS-2 (36-F9): a save sent with no date takes the server's gym day when it is first
 * written, so a retry after gym midnight asks for a day that is not the stored one. The caller
 * passes `null` for the day then; the returning key still has to match its own rows on athlete,
 * test, side, note and result, and the stored day is the answer. A typed date is compared as before.
 */
export function dateIsBlank(value: unknown): boolean {
  return value === undefined || value === null || value === '';
}

/** The assessment id of one row of one keyed save. */
export function keyedAssessmentId(
  organizationId: string, requestKey: string, athleteId: string, protocolId: string, side: string,
): string {
  return uuidFromHash(
    createHash('sha256').update(JSON.stringify(['assessment-key', organizationId, requestKey, athleteId, protocolId, side])).digest('hex'),
  );
}

export interface ExpectedKeyedRow {
  assessmentId: string;
  protocolId: string;
  result: Record<string, unknown>;
}

interface StoredRow {
  assessment_id: string;
  athlete_id: string;
  protocol_id: string;
  administered_on: string;
  conditions_note: string;
  result: Record<string, unknown> | null;
}

const KEY_REUSED = () => new ConflictError(
  'This save was already recorded with different numbers. The first numbers are kept, and nothing from this attempt was saved.',
  'ASSESSMENT_REQUEST_KEY_REUSED',
);

function sameResult(stored: Record<string, unknown> | null, sent: Record<string, unknown>): boolean {
  const a = stored ?? {};
  const keys = Object.keys(sent);
  if (Object.keys(a).length !== keys.length) return false;
  return keys.every((k) => (typeof sent[k] === 'number' ? Number(a[k]) === sent[k] : a[k] === sent[k]));
}

/**
 * Looks for the rows of a keyed save already written. null: none are, so write them. Rows found:
 * each expected row must be there and equal to what is sent (athlete, test, date, note, result),
 * else a 409 that says nothing about whose rows they are. Reads this organization's rows only.
 */
export async function findKeyedSave(
  organizationId: string,
  athleteId: string,
  /** The day the save asked for, or `null` when it asked for none (the stored day is then not compared). */
  administeredOn: string | null,
  note: string,
  expected: readonly ExpectedKeyedRow[],
): Promise<string[] | null> {
  const ids = expected.map((e) => e.assessmentId);
  const stored = await query<StoredRow>(
    `select assessment_id, athlete_id, protocol_id, administered_on::text as administered_on, conditions_note, result
       from pilot.assessments where organization_id = $1 and assessment_id = any($2::uuid[])`,
    [organizationId, ids],
  );
  if (stored.length === 0) return null;
  for (const want of expected) {
    const have = stored.find((s) => s.assessment_id === want.assessmentId);
    if (!have || have.athlete_id !== athleteId || have.protocol_id !== want.protocolId
      || (administeredOn !== null && have.administered_on !== administeredOn) || (have.conditions_note ?? '') !== note
      || !sameResult(have.result, want.result)) throw KEY_REUSED();
  }
  return ids;
}
