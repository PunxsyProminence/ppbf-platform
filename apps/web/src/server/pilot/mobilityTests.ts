import { randomUUID } from 'node:crypto';

import { dateIsBlank, findKeyedSave, keyedAssessmentId, type ExpectedKeyedRow } from './assessmentRequestKey';

import { PPBF_ASSESSMENT_PROTOCOLS, readStoredNumber } from './assessmentResults';
import { query, queryOne } from './db';
import { ConflictError, NotFoundError, ValidationError } from './errors';

// MOBILITY TESTS FOR ONE ATHLETE (lane PHYS-1a; CAP-D-019; docs/current/PHYS1_PLAN.md,
// OVERWATCH GO 2026-12-07, Q1 = A).
//
// NO NEW TABLE. A test is a pilot.assessment_protocols row of the gym whose protocol_id
// starts with MOBILITY_PREFIX; a reading is a pilot.assessments row against it, as the
// jump test is (assessmentResults.ts). The athlete and a linked guardian see a reading's
// result through the athlete-record route as they see a jump; the note is conditions_note,
// which that route keeps staff-only (intake.ts assessmentColumnsForReader). So the result
// holds only fixed choices (value, unit, side, method), never free text.
//
// THE LIST IS THE GYM'S DATA. Six starters (Long Road LR-026, catalog rows PP-T03..PP-T08,
// batch CRB-03, D-OQ181) are written the first time a coach saves anything mobility and
// never updated or revived; a coach adds tests, takes them off (active false) and puts them
// back. The catalog's cut-offs are not carried: nothing calls a reading good or bad, and
// nothing reads one to stop or change training.
//
// AUTHORIZATION IS THE CALLER'S (assertActorCanAccessAthlete in the route). Every statement
// is bound to the caller's organization and to the mobility prefix.

export const MOBILITY_PREFIX = 'ppbf-mobility-';
const VERSION = 1;

export const MOBILITY_STARTER_TESTS = [
  { protocol_id: 'ppbf-mobility-knee-to-wall', name: 'Knee-to-wall (ankle)', usual_unit: 'cm', source_ref: 'PP-T03',
    how: 'Foot perpendicular to wall, knee drives to wall keeping heel down. Measure toe-to-wall distance at the point the heel lifts' },
  { protocol_id: 'ppbf-mobility-hip-ir', name: 'Hip internal rotation (lying face down)', usual_unit: 'deg', source_ref: 'PP-T04',
    how: 'Prone, knee at 90°, rotate lower leg outward' },
  { protocol_id: 'ppbf-mobility-hip-er', name: 'Hip external rotation (lying face down)', usual_unit: 'deg', source_ref: 'PP-T05',
    how: 'Prone, knee at 90°, rotate lower leg inward' },
  { protocol_id: 'ppbf-mobility-trunk-rotation', name: 'Seated trunk rotation', usual_unit: 'deg', source_ref: 'PP-T06',
    how: 'Seated on a bench, hips locked, rotate with a dowel across the chest' },
  { protocol_id: 'ppbf-mobility-shoulder-ir', name: 'Shoulder internal rotation (lying on back)', usual_unit: 'deg', source_ref: 'PP-T07',
    how: 'Supine, arm abducted 90°, elbow 90°, rotate hand toward floor' },
  { protocol_id: 'ppbf-mobility-shoulder-er', name: 'Shoulder external rotation (lying on back)', usual_unit: 'deg', source_ref: 'PP-T08',
    how: 'Same position, rotate hand overhead' },
] as const;

export const MOBILITY_METHODS = [
  { id: 'goniometer', label: 'Goniometer' },
  { id: 'phone_angle_app', label: 'Phone angle app' },
  { id: 'tape_measure', label: 'Tape measure' },
  { id: 'by_eye', label: 'By eye' },
  { id: 'other', label: 'Other (say how in the note)' },
] as const;

/** Typing-slip bounds, not norms: they refuse a typo, nothing a real reading could produce. */
export const MOBILITY_UNITS = [
  { id: 'deg', label: 'degrees', max: 180 },
  { id: 'cm', label: 'cm', max: 60 },
] as const;

const SIDES = ['left', 'right', 'none'] as const;
export type MobilitySide = (typeof SIDES)[number];

export interface MobilityTest {
  protocol_id: string;
  name: string;
  how: string;
  equipment: string;
  active: boolean;
  /** False for a starter not yet written for this gym; the first mobility save writes it. */
  saved: boolean;
  usual_unit: string | null;
  source_ref: string | null;
}

export interface MobilityReading {
  assessment_id: string;
  protocol_id: string;
  test_name: string;
  test_active: boolean;
  administered_on: string;
  side: MobilitySide;
  value: number;
  unit: string;
  method: string;
  assessor_role: string | null;
  note: string;
  recorded_at: string;
}

export interface MobilityWriter {
  organizationId: string;
  accountId: string;
  role: string;
}

/** Writes the starter rows this gym does not have. Never updates a row, so a test taken off stays off. */
export async function ensureMobilityStarterTests(organizationId: string): Promise<void> {
  await query(
    `insert into pilot.assessment_protocols
       (organization_id, protocol_id, protocol_version, name, measure_kind, source_ref,
        quality_measured, protocol_summary)
     select $1, s.protocol_id, $2, s.name, 'physical_test', s.source_ref, 'Mobility', s.how
     from unnest($3::text[], $4::text[], $5::text[], $6::text[]) as s(protocol_id, name, source_ref, how)
     on conflict do nothing`,
    [
      organizationId,
      VERSION,
      MOBILITY_STARTER_TESTS.map((t) => t.protocol_id),
      MOBILITY_STARTER_TESTS.map((t) => t.name),
      MOBILITY_STARTER_TESTS.map((t) => t.source_ref),
      MOBILITY_STARTER_TESTS.map((t) => t.how),
    ],
  );
}

interface TestRow {
  protocol_id: string;
  name: string;
  protocol_summary: string;
  equipment_needed: string;
  active: boolean;
  source_ref: string | null;
}

const TEST_FIELDS = 'protocol_id, name, protocol_summary, equipment_needed, active, source_ref';

function toTest(row: TestRow): MobilityTest {
  const starter = MOBILITY_STARTER_TESTS.find((t) => t.protocol_id === row.protocol_id);
  return {
    protocol_id: row.protocol_id,
    name: row.name,
    how: row.protocol_summary,
    equipment: row.equipment_needed,
    active: row.active,
    saved: true,
    usual_unit: starter?.usual_unit ?? null,
    source_ref: row.source_ref,
  };
}

/** The gym's mobility tests, starters first, then the coach's in the order added. Read-only. */
export async function listMobilityTests(organizationId: string): Promise<MobilityTest[]> {
  const rows = await query<TestRow>(
    `select ${TEST_FIELDS} from pilot.assessment_protocols
     where organization_id = $1 and protocol_version = $2 and starts_with(protocol_id, $3)
     order by created_at, protocol_id`,
    [organizationId, VERSION, MOBILITY_PREFIX],
  );
  // A starter is offered unsaved only if its name is free: the one-active-name index covers
  // every protocol of the gym, so ensure would skip a starter whose name another row holds.
  const activeNames = new Set((await query<{ name: string }>(
    `select name from pilot.assessment_protocols where organization_id = $1 and active`, [organizationId],
  )).map((r) => r.name));
  const unsaved = MOBILITY_STARTER_TESTS
    .filter((t) => !rows.some((r) => r.protocol_id === t.protocol_id) && !activeNames.has(t.name))
    .map((t): MobilityTest => ({
      protocol_id: t.protocol_id, name: t.name, how: t.how, equipment: '', active: true, saved: false,
      usual_unit: t.usual_unit, source_ref: t.source_ref,
    }));
  const starterRank = (id: string) => {
    const i = MOBILITY_STARTER_TESTS.findIndex((t) => t.protocol_id === id);
    return i === -1 ? MOBILITY_STARTER_TESTS.length : i;
  };
  return [...rows.map(toTest), ...unsaved].sort((a, b) => starterRank(a.protocol_id) - starterRank(b.protocol_id));
}

function requiredText(value: unknown, label: string, max: number, code: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > max) {
    throw new ValidationError(`${label} is required, up to ${max} characters.`, code);
  }
  return text;
}

export async function addMobilityTest(
  organizationId: string,
  input: { name: unknown; how: unknown; equipment?: unknown },
): Promise<MobilityTest> {
  const name = requiredText(input.name, 'The test name', 80, 'MOBILITY_TEST_NAME_INVALID');
  const how = requiredText(input.how, 'How the test is done', 500, 'MOBILITY_TEST_HOW_INVALID');
  if (input.equipment !== undefined && input.equipment !== null && typeof input.equipment !== 'string') {
    throw new ValidationError('Equipment must be text.', 'MOBILITY_TEST_EQUIPMENT_INVALID');
  }
  const equipment = (input.equipment ?? '').trim();
  // The jump, shuttle and skill-rating rows are created on a gym's first such save and need
  // their names free (one active name per gym), so a mobility test cannot take one.
  if (PPBF_ASSESSMENT_PROTOCOLS.some((p) => p.name === name)) {
    throw new ConflictError("That name is kept for the gym's jump, shuttle or skill-rating test. Choose another.", 'MOBILITY_TEST_NAME_RESERVED');
  }
  if (equipment.length > 200) {
    throw new ValidationError('Equipment is limited to 200 characters.', 'MOBILITY_TEST_EQUIPMENT_INVALID');
  }
  const row = await queryOne<TestRow>(
    `insert into pilot.assessment_protocols
       (organization_id, protocol_id, protocol_version, name, measure_kind, source_ref,
        quality_measured, protocol_summary, equipment_needed)
     values ($1, $2, $3, $4, 'physical_test', 'coach-added', 'Mobility', $5, $6)
     on conflict do nothing
     returning ${TEST_FIELDS}`,
    [organizationId, `${MOBILITY_PREFIX}c-${randomUUID().replace(/-/g, '').slice(0, 16)}`, VERSION, name, how, equipment],
  );
  // The only conflict a random id can meet is the gym's one-active-name index, which covers
  // every protocol of the gym, not only this list.
  if (!row) throw new ConflictError('A test with this name is already in use in this gym.', 'MOBILITY_TEST_NAME_TAKEN');
  return toTest(row);
}

/** Takes one of this gym's mobility tests off the list, or puts it back. Readings already saved stay. */
export async function setMobilityTestActive(
  organizationId: string,
  protocolId: unknown,
  active: unknown,
): Promise<MobilityTest> {
  if (typeof protocolId !== 'string' || !protocolId.startsWith(MOBILITY_PREFIX) || typeof active !== 'boolean') {
    throw new ValidationError('Name a mobility test and whether it is on the list.', 'MOBILITY_TEST_ACTIVE_INVALID');
  }
  let row: TestRow | null;
  try {
    row = await queryOne<TestRow>(
      `update pilot.assessment_protocols set active = $4, updated_at = now()
       where organization_id = $1 and protocol_id = $2 and protocol_version = $3 and starts_with(protocol_id, $5)
       returning ${TEST_FIELDS}`,
      [organizationId, protocolId, VERSION, active, MOBILITY_PREFIX],
    );
  } catch (error) {
    if ((error as { code?: string }).code === '23505') {
      throw new ConflictError('A test with this name is already in use in this gym.', 'MOBILITY_TEST_NAME_TAKEN');
    }
    throw error;
  }
  if (!row) throw new NotFoundError("That test is not on this gym's mobility list.", 'MOBILITY_TEST_NOT_FOUND');
  return toTest(row);
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The jump test's date rule (assessmentResults.ts parseAdministeredOn): a real date, not in the future. */
function parseDate(value: unknown, today: string): string {
  if (value === undefined || value === null || value === '') return today;
  const parsed = typeof value === 'string' && ISO_DATE.test(value) ? new Date(`${value}T00:00:00Z`) : null;
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value || value < '2000-01-01') {
    throw new ValidationError('The test date must be a date (YYYY-MM-DD).', 'ASSESSMENT_DATE_INVALID');
  }
  if (value > today) throw new ValidationError('The test date cannot be in the future.', 'ASSESSMENT_DATE_FUTURE');
  return value;
}

export interface RecordMobilityInput {
  /** TESTPANELS-1: one press of save; sent again on a retry. Absent = an unkeyed save. */
  requestKey?: string | null;
  athleteId: string;
  protocolId: unknown;
  administeredOn?: unknown;
  method: unknown;
  unit: unknown;
  readings: unknown;
  note?: unknown;
  /** Gym-local today (YYYY-MM-DD), from the caller. */
  today: string;
}

/** One save: a left and a right reading, one of them, or one with no side, written in ONE statement. */
export async function recordMobilityReadings(writer: MobilityWriter, input: RecordMobilityInput): Promise<MobilityReading[]> {
  if (typeof input.protocolId !== 'string' || !input.protocolId.startsWith(MOBILITY_PREFIX)) {
    throw new ValidationError('Choose a mobility test.', 'MOBILITY_TEST_INVALID');
  }
  const method = MOBILITY_METHODS.find((m) => m.id === input.method);
  if (!method) throw new ValidationError('Choose how the test was measured.', 'MOBILITY_METHOD_INVALID');
  const unit = MOBILITY_UNITS.find((u) => u.id === input.unit);
  if (!unit) throw new ValidationError('Choose degrees or cm.', 'MOBILITY_UNIT_INVALID');
  if (!Array.isArray(input.readings) || input.readings.length < 1 || input.readings.length > 2) {
    throw new ValidationError('Enter a reading for one or both sides.', 'MOBILITY_READINGS_INVALID');
  }
  const sides: MobilitySide[] = [];
  const values: number[] = [];
  for (const entry of input.readings) {
    const candidate = (entry ?? {}) as { side?: unknown; value?: unknown };
    const side = SIDES.find((s) => s === candidate.side);
    if (!side || sides.includes(side)) {
      throw new ValidationError('Each reading is left, right or no side, once each.', 'MOBILITY_SIDE_INVALID');
    }
    const raw = typeof candidate.value === 'number' ? candidate.value : Number.NaN;
    const value = Math.round(raw * 10) / 10;
    if (!Number.isFinite(value) || raw < 0 || value > unit.max) {
      throw new ValidationError(`Enter each reading in ${unit.label}, from 0 to ${unit.max}.`, 'MOBILITY_VALUE_INVALID');
    }
    sides.push(side);
    values.push(value);
  }
  if (sides.includes('none') && sides.length > 1) throw new ValidationError('A reading with no side is saved on its own.', 'MOBILITY_SIDE_INVALID');
  const administeredOn = parseDate(input.administeredOn, input.today);
  if (input.note !== undefined && input.note !== null && typeof input.note !== 'string') {
    throw new ValidationError('The note must be text.', 'ASSESSMENT_NOTE_INVALID');
  }
  const note = (input.note ?? '').trim();
  if (note.length > 500) throw new ValidationError('The note is limited to 500 characters.', 'ASSESSMENT_NOTE_TOO_LONG');

  const test = await queryOne<{ protocol_id: string }>(
    `select protocol_id from pilot.assessment_protocols
     where organization_id = $1 and protocol_id = $2 and protocol_version = $3 and active and starts_with(protocol_id, $4)`,
    [writer.organizationId, input.protocolId, VERSION, MOBILITY_PREFIX],
  );
  if (!test) throw new ValidationError("That test is not on this gym's mobility list.", 'MOBILITY_TEST_INVALID');
  const athlete = await queryOne<{ athlete_id: string }>(
    `select athlete_id from pilot.athletes where organization_id = $1 and athlete_id = $2 and deleted_at is null`,
    [writer.organizationId, input.athleteId],
  );
  if (!athlete) throw new Error('Forbidden: athlete does not belong to organization');

  // TESTPANELS-1: a keyed save has fixed ids, so a retry finds its own rows instead of writing again.
  const keyed: ExpectedKeyedRow[] | null = input.requestKey
    ? sides.map((side, i) => ({
      assessmentId: keyedAssessmentId(writer.organizationId, input.requestKey as string, input.athleteId, input.protocolId as string, side),
      protocolId: input.protocolId as string,
      result: { value: values[i], unit: unit.id, side, method: method.id },
    }))
    : null;
  const readKeyed = async (): Promise<MobilityReading[] | null> => {
    const ids = keyed ? await findKeyedSave(writer.organizationId, input.athleteId, dateIsBlank(input.administeredOn) ? null : administeredOn, note, keyed) : null;
    if (!ids) return null;
    const stored = await query<ReadingRow>(
      `select a.assessment_id, a.protocol_id, a.result, a.administered_on::text as administered_on, a.assessor_role,
              a.conditions_note, a.created_at, p.name as test_name, p.active as test_active
         from pilot.assessments a
         join pilot.assessment_protocols p
           on p.organization_id = a.organization_id and p.protocol_id = a.protocol_id and p.protocol_version = a.protocol_version
        where a.organization_id = $1 and a.assessment_id = any($2::uuid[])
        order by a.result->>'side', a.assessment_id`,
      [writer.organizationId, ids],
    );
    return stored.map(toReading);
  };
  const prior = await readKeyed();
  if (prior) return prior;

  // The joins repeat both checks inside the one statement, so a test taken off or an athlete
  // deleted between the checks above and this statement writes nothing at all.
  const rows = await query<ReadingRow>(
    `with saved as (
       insert into pilot.assessments
         (organization_id, assessment_id, athlete_id, assessor_account_id, assessment_type, result,
          protocol_id, protocol_version, administration_kind, administered_on, assessor_role, conditions_note)
       select $1, r.id::uuid, ath.athlete_id, $3, 'physical_test',
              jsonb_build_object('value', r.value, 'unit', $4::text, 'side', r.side, 'method', $5::text),
              p.protocol_id, p.protocol_version, 'ad_hoc', $6::date, $7, $8
       from unnest($9::text[], $10::numeric[], $14::text[]) as r(side, value, id)
       join pilot.athletes ath on ath.organization_id = $1 and ath.athlete_id = $2 and ath.deleted_at is null
       join pilot.assessment_protocols p
         on p.organization_id = $1 and p.protocol_id = $11 and p.protocol_version = $12 and p.active
        and starts_with(p.protocol_id, $13)
       on conflict (organization_id, assessment_id) do nothing
       returning *
     )
     select s.assessment_id, s.protocol_id, s.result, s.administered_on::text as administered_on, s.assessor_role,
            s.conditions_note, s.created_at, p.name as test_name, p.active as test_active
     from saved s
     join pilot.assessment_protocols p
       on p.organization_id = s.organization_id and p.protocol_id = s.protocol_id and p.protocol_version = s.protocol_version
     order by s.result->>'side', s.assessment_id`,
    [writer.organizationId, input.athleteId, writer.accountId, unit.id, method.id, administeredOn, writer.role, note,
      sides, values, input.protocolId, VERSION, MOBILITY_PREFIX,
      keyed ? keyed.map((k) => k.assessmentId) : sides.map(() => randomUUID())],
  );
  if (rows.length !== sides.length) {
    // A twin of this keyed save won the race: its rows are the answer.
    const twin = await readKeyed();
    if (twin) return twin;
    // Nothing was written (the joins are on constants). Say which check failed in between.
    const still = await queryOne<{ active: boolean }>(
      `select active from pilot.assessment_protocols where organization_id = $1 and protocol_id = $2 and protocol_version = $3`,
      [writer.organizationId, input.protocolId, VERSION],
    );
    if (!still?.active) throw new ValidationError("That test is not on this gym's mobility list.", 'MOBILITY_TEST_INVALID');
    throw new Error('Forbidden: athlete does not belong to organization');
  }
  return rows.map(toReading);
}

interface ReadingRow {
  assessment_id: string;
  protocol_id: string;
  result: Record<string, unknown>;
  administered_on: string;
  assessor_role: string | null;
  conditions_note: string;
  created_at: string;
  test_name: string;
  test_active: boolean;
}

function toReading(row: ReadingRow): MobilityReading {
  const result = row.result ?? {};
  return {
    assessment_id: row.assessment_id,
    protocol_id: row.protocol_id,
    test_name: row.test_name,
    test_active: row.test_active,
    administered_on: row.administered_on,
    side: (SIDES.find((s) => s === result.side) ?? 'none'),
    value: readStoredNumber(result.value),
    unit: String(result.unit ?? ''),
    method: String(result.method ?? ''),
    assessor_role: row.assessor_role,
    note: row.conditions_note ?? '',
    recorded_at: new Date(row.created_at).toISOString(),
  };
}

export const MOBILITY_HISTORY_LIMIT = 500;

/** ONE athlete's own mobility readings, newest first; `truncated` says older ones exist. Nothing aggregated. */
export async function listMobilityReadings(
  organizationId: string,
  athleteId: string,
): Promise<{ readings: MobilityReading[]; truncated: boolean }> {
  const rows = await query<ReadingRow>(
    `select a.assessment_id, a.protocol_id, a.result, a.administered_on::text as administered_on, a.assessor_role,
            a.conditions_note, a.created_at, p.name as test_name, p.active as test_active
     from pilot.assessments a
     join pilot.athletes ath
       on ath.organization_id = a.organization_id and ath.athlete_id = a.athlete_id and ath.deleted_at is null
     join pilot.assessment_protocols p
       on p.organization_id = a.organization_id and p.protocol_id = a.protocol_id and p.protocol_version = a.protocol_version
     where a.organization_id = $1 and a.athlete_id = $2 and a.administered_on is not null
       and starts_with(a.protocol_id, $3)
     order by a.administered_on desc, a.created_at desc, a.result->>'side', a.assessment_id
     limit $4`,
    [organizationId, athleteId, MOBILITY_PREFIX, MOBILITY_HISTORY_LIMIT + 1],
  );
  // A reading with no stored number is left out, never shown as 0 (25D-F7).
  const readings = rows.slice(0, MOBILITY_HISTORY_LIMIT).map(toReading).filter((reading) => Number.isFinite(reading.value));
  return { readings, truncated: rows.length > MOBILITY_HISTORY_LIMIT };
}
