import { randomUUID } from 'node:crypto';

import { dateIsBlank, findKeyedSave, keyedAssessmentId, type ExpectedKeyedRow } from './assessmentRequestKey';
import { query, queryOne } from './db';
import { readStoredNumber } from './assessmentResults';
import { ValidationError } from './errors';

// A COACH RECORDS ONE NUMBER FOR THREE OF THE IMPORTED PHYSICAL TESTS (TESTREC-1 PR b, D1).
// D1 is an AI decision under Jason's 2026-12-11 words, not his own ruling; the skinfolds reader rule
// is App Overwatch's decision on PR #2712 (intake.ts FAMILY_WITHHELD_ASSESSMENT_PROTOCOL_IDS).
//
// NO NEW TABLE, NO NEW PROTOCOL ROW. The tests are rows of the assessment catalog the content import
// loads (seed-data/assessment-catalog/seed_assessment_protocols.csv); this module writes a
// pilot.assessments row against the gym's own active row and refuses a test the gym has not loaded.
// It never creates a protocol row.
//
// ONE NUMBER, ONE UNIT. The unit comes from this table, never from the client. Each unit is the
// one the protocol's own text states (importedTestResults.test.ts reads the seed file and fails if a
// quoted phrase stops being there). Tests with several numbers, or no stated unit, are left out.
// A result is shown as recorded: no total, no average, no better or worse.

export interface ImportedTestSpec {
  protocol_id: string;
  unit: 'mm' | 'm/s' | 'km/h';
  /** Typing-slip bound, not a norm and not a judgment. PROPOSED. */
  max: number;
  /** The phrase in the protocol's text that states the unit. */
  unit_phrase: string;
  /** Said under the number box when the protocol's text allows more than one way to get the number. */
  entry_note?: string;
}

export const IMPORTED_TESTS: readonly ImportedTestSpec[] = [
  { protocol_id: 'PP-T17', unit: 'mm', max: 500, unit_phrase: 'Track the raw sum in mm' },
  {
    protocol_id: 'PP-T22', unit: 'm/s', max: 10, unit_phrase: 'height/contact-time in m/s',
    // The protocol text also allows flight time ÷ contact time, which is a plain ratio, not m/s.
    entry_note: 'Enter jump height divided by ground contact time, in m/s. The flight-time version the protocol also allows is a different number and is not recorded here.',
  },
  { protocol_id: 'PP-T29', unit: 'km/h', max: 30, unit_phrase: 'increasing 0.5 km·h⁻¹ per stage' },
];
export const IMPORTED_TEST_IDS = IMPORTED_TESTS.map((t) => t.protocol_id);
export const IMPORTED_HISTORY_LIMIT = 200;

export interface ImportedTest {
  protocol_id: string;
  name: string;
  summary: string;
  unit: string;
  max: number;
  /** How the number must be worked out, when the protocol allows more than one way. */
  entry_note: string;
  /** False when this gym has no active row for the test: it can be listed, not recorded. */
  loaded: boolean;
}

export interface ImportedResult {
  assessment_id: string;
  protocol_id: string;
  protocol_version: number;
  test_name: string;
  administered_on: string;
  value: number;
  unit: string;
  recorded_at: string;
}

export interface ImportedWriter {
  organizationId: string;
  accountId: string;
  role: string;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function parseDate(value: unknown, today: string): string {
  if (value === undefined || value === null || value === '') return today;
  const parsed = typeof value === 'string' && ISO_DATE.test(value) ? new Date(`${value}T00:00:00Z`) : null;
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value || value < '2000-01-01') {
    throw new ValidationError('The test date must be a date (YYYY-MM-DD).', 'ASSESSMENT_DATE_INVALID');
  }
  if (value > today) throw new ValidationError('The test date cannot be in the future.', 'ASSESSMENT_DATE_FUTURE');
  return value;
}

/** This gym's rows for the three tests: loaded ones with their protocol text, the rest marked not loaded. */
export async function listImportedTests(organizationId: string): Promise<ImportedTest[]> {
  const rows = await query<{ protocol_id: string; name: string; protocol_summary: string }>(
    `select distinct on (protocol_id) protocol_id, name, protocol_summary
     from pilot.assessment_protocols
     where organization_id = $1 and protocol_id = any($2::text[]) and active
     order by protocol_id, protocol_version desc`,
    [organizationId, IMPORTED_TEST_IDS],
  );
  return IMPORTED_TESTS.map((spec) => {
    const row = rows.find((r) => r.protocol_id === spec.protocol_id);
    return {
      protocol_id: spec.protocol_id,
      name: row?.name ?? spec.protocol_id,
      summary: row?.protocol_summary ?? '',
      unit: spec.unit,
      max: spec.max,
      entry_note: spec.entry_note ?? '',
      loaded: !!row,
    };
  });
}

export interface RecordImportedInput {
  /** TESTPANELS-1: one press of save; sent again on a retry. Absent = an unkeyed save. */
  requestKey?: string | null;
  athleteId: string;
  protocolId: unknown;
  value: unknown;
  administeredOn?: unknown;
  note?: unknown;
  /** Gym-local today (YYYY-MM-DD), from the caller. */
  today: string;
}

/** One saved result: the number and its unit from the table, written in ONE statement. */
export async function recordImportedTestResult(writer: ImportedWriter, input: RecordImportedInput): Promise<ImportedResult> {
  const spec = IMPORTED_TESTS.find((t) => t.protocol_id === input.protocolId);
  if (!spec) throw new ValidationError('Choose one of the listed tests.', 'IMPORTED_TEST_INVALID');
  const raw = typeof input.value === 'number' ? input.value : Number.NaN;
  const value = Math.round(raw * 100) / 100;
  if (!Number.isFinite(value) || value <= 0 || value > spec.max) {
    throw new ValidationError(
      `That number looks like a typing slip. Enter it in ${spec.unit}, above 0 and up to ${spec.max}.`,
      'IMPORTED_VALUE_INVALID',
    );
  }
  const administeredOn = parseDate(input.administeredOn, input.today);
  if (input.note !== undefined && input.note !== null && typeof input.note !== 'string') {
    throw new ValidationError('The note must be text.', 'ASSESSMENT_NOTE_INVALID');
  }
  const note = (input.note ?? '').trim();
  if (note.length > 500) throw new ValidationError('The note is limited to 500 characters.', 'ASSESSMENT_NOTE_TOO_LONG');

  const athlete = await queryOne<{ athlete_id: string }>(
    `select athlete_id from pilot.athletes where organization_id = $1 and athlete_id = $2 and deleted_at is null`,
    [writer.organizationId, input.athleteId],
  );
  if (!athlete) throw new Error('Forbidden: athlete does not belong to organization');

  // TESTPANELS-1: a keyed save has a fixed id, so a retry finds its own row instead of writing again.
  const keyed: ExpectedKeyedRow[] | null = input.requestKey
    ? [{
      assessmentId: keyedAssessmentId(writer.organizationId, input.requestKey, input.athleteId, spec.protocol_id, 'none'),
      protocolId: spec.protocol_id,
      result: { value, unit: spec.unit },
    }]
    : null;
  const readKeyed = async (): Promise<ImportedResult | null> => {
    const ids = keyed ? await findKeyedSave(writer.organizationId, input.athleteId, dateIsBlank(input.administeredOn) ? null : administeredOn, note, keyed) : null;
    if (!ids) return null;
    const stored = await query<Parameters<typeof toResult>[0]>(
      `select a.assessment_id, a.protocol_id, a.protocol_version, a.result, a.administered_on::text as administered_on,
              a.created_at, p.name as test_name
         from pilot.assessments a
         join pilot.assessment_protocols p
           on p.organization_id = a.organization_id and p.protocol_id = a.protocol_id and p.protocol_version = a.protocol_version
        where a.organization_id = $1 and a.assessment_id = $2::uuid`,
      [writer.organizationId, ids[0]],
    );
    return stored[0] ? toResult(stored[0]) : null;
  };
  const prior = await readKeyed();
  if (prior) return prior;

  // The protocol row and the athlete are joined inside the one statement, so a test taken off or an
  // athlete deleted after the check above writes nothing.
  const rows = await query<{
    assessment_id: string; protocol_id: string; protocol_version: number; result: Record<string, unknown>;
    administered_on: string; created_at: string; test_name: string;
  }>(
    `with saved as (
       insert into pilot.assessments
         (organization_id, assessment_id, athlete_id, assessor_account_id, assessment_type, result,
          protocol_id, protocol_version, administration_kind, administered_on, assessor_role, conditions_note)
       select $1, $10::uuid, ath.athlete_id, $3, 'physical_test',
              jsonb_build_object('value', $4::numeric, 'unit', $5::text),
              p.protocol_id, p.protocol_version, 'ad_hoc', $6::date, $7, $8
       from pilot.athletes ath
       join lateral (
         select protocol_id, protocol_version from pilot.assessment_protocols
         where organization_id = $1 and protocol_id = $9 and active
         order by protocol_version desc limit 1
       ) p on true
       where ath.organization_id = $1 and ath.athlete_id = $2 and ath.deleted_at is null
       on conflict (organization_id, assessment_id) do nothing
       returning *
     )
     select s.assessment_id, s.protocol_id, s.protocol_version, s.result, s.administered_on::text as administered_on,
            s.created_at, p.name as test_name
     from saved s
     join pilot.assessment_protocols p
       on p.organization_id = s.organization_id and p.protocol_id = s.protocol_id and p.protocol_version = s.protocol_version`,
    [writer.organizationId, input.athleteId, writer.accountId, value, spec.unit, administeredOn, writer.role, note, spec.protocol_id,
      keyed ? keyed[0].assessmentId : randomUUID()],
  );
  if (rows.length !== 1) {
    // A twin of this keyed save won the race: its row is the answer.
    const twin = await readKeyed();
    if (twin) return twin;
    throw new ValidationError("That test is not loaded for this gym, so a result cannot be saved.", 'IMPORTED_TEST_NOT_LOADED');
  }
  return toResult(rows[0]);
}

function toResult(row: {
  assessment_id: string; protocol_id: string; protocol_version: number; result: Record<string, unknown>;
  administered_on: string; created_at: string; test_name: string;
}): ImportedResult {
  const result = row.result ?? {};
  return {
    assessment_id: row.assessment_id,
    protocol_id: row.protocol_id,
    protocol_version: Number(row.protocol_version),
    test_name: row.test_name,
    administered_on: row.administered_on,
    value: readStoredNumber(result.value),
    unit: String(result.unit ?? ''),
    recorded_at: new Date(row.created_at).toISOString(),
  };
}

/** ONE athlete's saved results of these tests, newest first; `truncated` says older ones exist. Coach side only. */
export async function listImportedTestResults(
  organizationId: string,
  athleteId: string,
): Promise<{ results: ImportedResult[]; truncated: boolean }> {
  const rows = await query<Parameters<typeof toResult>[0]>(
    `select a.assessment_id, a.protocol_id, a.protocol_version, a.result, a.administered_on::text as administered_on,
            a.created_at, p.name as test_name
     from pilot.assessments a
     join pilot.athletes ath
       on ath.organization_id = a.organization_id and ath.athlete_id = a.athlete_id and ath.deleted_at is null
     join pilot.assessment_protocols p
       on p.organization_id = a.organization_id and p.protocol_id = a.protocol_id and p.protocol_version = a.protocol_version
     where a.organization_id = $1 and a.athlete_id = $2 and a.administered_on is not null
       and a.protocol_id = any($3::text[])
     order by a.administered_on desc, a.created_at desc, a.assessment_id
     limit $4`,
    [organizationId, athleteId, IMPORTED_TEST_IDS, IMPORTED_HISTORY_LIMIT + 1],
  );
  // A result with no stored number is left out, never shown as 0 (25D-F7).
  const results = rows.slice(0, IMPORTED_HISTORY_LIMIT).map(toResult).filter((r) => Number.isFinite(r.value));
  return { results, truncated: rows.length > IMPORTED_HISTORY_LIMIT };
}
