import { randomUUID } from 'node:crypto';

import { dateIsBlank, findKeyedSave, keyedAssessmentId, type ExpectedKeyedRow } from './assessmentRequestKey';
import { query, queryOne } from './db';
import { ValidationError } from './errors';
import { SKILL_FAMILY_IDS, SKILL_FAMILY_NAMES, type SkillFamilyId } from './skillFamilies';

// A COACH RECORDS ONE ATHLETE'S JUMP TEST AND SKILL RATINGS, AND READS THAT
// ATHLETE'S OWN HISTORY BACK. Map items 7-8 (ELITE-BOXING app map, 2026-10-04).
//
// NO NEW TABLE. pilot.assessments already carries protocol_id/version,
// administered_on, assessor_role and a jsonb result, and
// pilot.assessment_protocols already has 'physical_test' and 'skill_rubric'
// (infra/azure/pilot_slice_postgres_assessment_protocols_migration.sql). What
// was missing was protocol rows for the gym, a writer, and a reader.
//
// OWNER DECISIONS (Jason, 2026-10-04, in the lane): jump test "can it be both
// or either" -> two protocols, countermovement jump height and standing broad
// jump distance, a coach records either or both; rating wording "A" -> the
// five levels in SKILL_RATING_LEVELS, verbatim.
//
// WHAT THIS MODULE DOES NOT DO, on purpose (engines rule: own record only).
// No total, average or combined score across skill families; no ranking; no
// read that spans more than one athlete. Each rating is one family on one
// date, and each jump is one number on one date.
//
// AUTHORIZATION IS THE CALLER'S. Every function takes an athlete id the route
// has already passed through assertActorCanAccessAthlete. The writes and the
// history read additionally re-check that the athlete is a live row in the
// organization, so a soft-deleted athlete is neither written to nor read.
//
// PROTOCOL ROWS ARE CREATED BY ensurePpbfAssessmentProtocols, called by the
// route before a write (GET stays read-only; with no rows yet it simply
// returns an empty history): idempotent, scoped to the caller's own
// organization, and never a migration seed. Every measurement-property field
// is left at the migration's explicit unvalidated default -- this module does
// not claim a reliability, a minimal detectable change or a retest interval
// the gym has not established.

export const JUMP_PROTOCOL_IDS = ['ppbf-jump-cmj-height', 'ppbf-jump-broad-distance'] as const;
export type JumpProtocolId = (typeof JUMP_PROTOCOL_IDS)[number];

/** The quarterly test day's aerobic test (OD-2026-10-17-026, Jason: "A: 20-m shuttle (Rec.)").
 *  Recorded as the level and shuttle the beep track shows, with no conversion to laps or a
 *  predicted fitness number (Overwatch's GO to L60). Written only by the test-day form. */
export const SHUTTLE_PROTOCOL_ID = 'ppbf-shuttle-20m';
/** Typing-slip bounds on what a beep track shows, not norms. PROPOSED. */
export const SHUTTLE_LEVEL_MAX = 21;
export const SHUTTLE_NUMBER_MAX = 16;

/** ATHL-1 (CAP-D-005; docs/current/ATHL1_PLAN.md). Jason 2026-12-09, as relayed by Overwatch
 *  on PR 2522: Q1 "C: All three" (these three tests), Q2 "A: Yes, like jumps (Rec.)" (the athlete
 *  and a linked guardian see a time as they see a jump; the note stays staff-only), Q3 "A: Times
 *  only (Rec.)" (no figure derived from two tests). A time is shown as recorded; nothing here calls
 *  one better or worse, and no reliability or smallest real change is claimed. */
export const SPRINT_10M_PROTOCOL_ID = 'ppbf-sprint-10m';
export const COD_505_PROTOCOL_ID = 'ppbf-cod-505-5m';
export const SHUTTLE_4X10_PROTOCOL_ID = 'ppbf-shuttle-4x10m';
export const TIMED_PROTOCOL_IDS = [SPRINT_10M_PROTOCOL_ID, COD_505_PROTOCOL_ID, SHUTTLE_4X10_PROTOCOL_ID] as const;
export type TimedProtocolId = (typeof TIMED_PROTOCOL_IDS)[number];

/** How a time was taken. Fixed choices only: `result` reaches the athlete and guardian through
 *  the athlete-record read, so free text belongs in the staff-only note. */
export const TIMING_METHODS = [
  { id: 'phone_app', label: 'Phone timing app' },
  { id: 'stopwatch', label: 'Stopwatch' },
  { id: 'timing_gates', label: 'Timing gates' },
  { id: 'other', label: 'Other (say how in the note)' },
] as const;
export type TimingMethod = (typeof TIMING_METHODS)[number]['id'];
export type TimedSide = 'left' | 'right' | 'none';

/** best_of: the tries the protocol asks for. sided: one time per turning foot (the 505).
 *  maxSeconds: a typing-slip bound, not a norm. */
export const TIMED_TEST_RULES: Record<TimedProtocolId, { bestOf: number; sided: boolean; maxSeconds: number }> = {
  [SPRINT_10M_PROTOCOL_ID]: { bestOf: 3, sided: false, maxSeconds: 30 },
  [COD_505_PROTOCOL_ID]: { bestOf: 3, sided: true, maxSeconds: 30 },
  [SHUTTLE_4X10_PROTOCOL_ID]: { bestOf: 1, sided: false, maxSeconds: 60 },
};

export const SKILL_RATING_SCALE = 'ppbf-skill-1-5-v1';

/** Jason 2026-10-04, option A. Index 0 is level 1. */
export const SKILL_RATING_LEVELS: ReadonlyArray<{ level: 1 | 2 | 3 | 4 | 5; label: string; description: string }> = [
  { level: 1, label: 'Learning', description: "Can't do it yet without step-by-step coaching" },
  { level: 2, label: 'Developing', description: 'Does it in slow drills, with mistakes' },
  { level: 3, label: 'Solid', description: 'Does it right in drills at full speed' },
  { level: 4, label: 'Applies', description: 'Uses it under pressure in partner work or sparring' },
  { level: 5, label: 'Sharp', description: 'Uses it automatically in hard sparring and bouts, and adapts it' },
];

/** The version every PPBF protocol row is written at; the test day writes against the same rows. */
export const PROTOCOL_VERSION = 1;
const SOURCE_REF = 'ppbf-coach-entry-v1';

export function skillRubricProtocolId(familyId: SkillFamilyId): string {
  return `ppbf-skill-rating-${familyId.toLowerCase()}`;
}

interface ProtocolSeed {
  protocol_id: string;
  name: string;
  measure_kind: 'physical_test' | 'skill_rubric';
  quality_measured: string;
  protocol_summary: string;
  equipment_needed: string;
  time_to_administer_min: number;
}

const RUBRIC_SUMMARY = SKILL_RATING_LEVELS
  .map((entry) => `${entry.level} ${entry.label}: ${entry.description}.`)
  .join(' ');

export const PPBF_ASSESSMENT_PROTOCOLS: readonly ProtocolSeed[] = [
  {
    protocol_id: 'ppbf-jump-cmj-height',
    name: 'Countermovement jump height',
    measure_kind: 'physical_test',
    quality_measured: 'Lower-body power (vertical)',
    protocol_summary:
      'Hands on hips, dip and jump straight up as high as possible. Three tries; record the best height in centimetres, as the jump app or mat reports it.',
    equipment_needed: 'Phone jump app or jump mat',
    time_to_administer_min: 5,
  },
  {
    protocol_id: 'ppbf-jump-broad-distance',
    name: 'Standing broad jump distance',
    measure_kind: 'physical_test',
    quality_measured: 'Lower-body power (horizontal)',
    protocol_summary:
      'Toes behind a line, swing and jump forward as far as possible, landing on both feet. Three tries; record the best distance in centimetres from the line to the back of the nearest heel.',
    equipment_needed: 'Tape measure and a floor line',
    time_to_administer_min: 5,
  },
  {
    protocol_id: SHUTTLE_PROTOCOL_ID,
    name: '20-m shuttle run',
    measure_kind: 'physical_test',
    quality_measured: 'Aerobic fitness',
    protocol_summary:
      'Run between two lines 20 m apart in time with the beep track; the pace rises each level. Record the last level and shuttle the athlete completed, as the track shows it.',
    equipment_needed: 'Cones or lines 20 m apart and the beep track',
    time_to_administer_min: 15,
  },
  {
    protocol_id: SPRINT_10M_PROTOCOL_ID,
    name: '10-m sprint',
    measure_kind: 'physical_test',
    quality_measured: 'Acceleration (short sprint)',
    protocol_summary:
      'Standing start, front foot just behind the start line. Sprint through the line 10 m away. Three tries with full rest; record the best time in seconds and how it was timed.',
    equipment_needed: 'Two lines 10 m apart, and a phone timing app or a stopwatch',
    time_to_administer_min: 10,
  },
  {
    protocol_id: COD_505_PROTOCOL_ID,
    name: '505 out-and-back (5 m)',
    measure_kind: 'physical_test',
    quality_measured: 'Change-of-direction speed',
    protocol_summary:
      'Start on a line, sprint 5 m to the turn line, plant a foot on or past it, turn and sprint back through the start line. Three tries turning off each foot, with full rest; record the best time for each turning foot in seconds and how it was timed.',
    equipment_needed: 'Two lines 5 m apart, and a phone timing app or a stopwatch',
    time_to_administer_min: 10,
  },
  {
    protocol_id: SHUTTLE_4X10_PROTOCOL_ID,
    name: '4 x 10 m shuttle run',
    measure_kind: 'physical_test',
    quality_measured: 'Speed of movement, agility and coordination',
    protocol_summary:
      'Two lines 10 m apart; one sponge on the start line, two on the far line. Start behind the start line with no sponge. Run to the far line, cross it with both feet and pick up a sponge; run back, cross the start line and swap it for the sponge there; run back and swap it for the last sponge; run through the start line without slowing. Four lengths of 10 m. One try; record the time in seconds and how it was timed.',
    equipment_needed: 'Two lines 10 m apart, three sponges, and a stopwatch or a phone timing app',
    time_to_administer_min: 10,
  },
  ...SKILL_FAMILY_IDS.map((familyId): ProtocolSeed => ({
    protocol_id: skillRubricProtocolId(familyId),
    name: `Skill rating: ${SKILL_FAMILY_NAMES[familyId]}`,
    measure_kind: 'skill_rubric',
    quality_measured: SKILL_FAMILY_NAMES[familyId],
    protocol_summary: `Coach rating on a 1-5 scale. ${RUBRIC_SUMMARY}`,
    equipment_needed: '',
    time_to_administer_min: 1,
  })),
];

const PPBF_PROTOCOL_IDS: readonly string[] = PPBF_ASSESSMENT_PROTOCOLS.map((p) => p.protocol_id);

/** True for the gym's built-in protocol ids; a content import must never write one (ASSESSVER-1). */
export function isBuiltInProtocolId(protocolId: string): boolean {
  return PPBF_PROTOCOL_IDS.includes(protocolId);
}

/**
 * Creates the gym's jump, 20-m shuttle, timed-test (ATHL-1) and skill-rating protocol rows if they are missing.
 * Never updates an existing row: a coach-edited or retired protocol is left
 * as it is. Throws if, afterwards, any of the rows is still absent (for
 * example an unrelated active protocol already holds the same name), because
 * every write below depends on the foreign key to these rows.
 */
export async function ensurePpbfAssessmentProtocols(organizationId: string): Promise<void> {
  const ids = PPBF_ASSESSMENT_PROTOCOLS.map((p) => p.protocol_id);
  await query(
    `insert into pilot.assessment_protocols
       (organization_id, protocol_id, protocol_version, name, measure_kind, source_ref,
        quality_measured, protocol_summary, equipment_needed, time_to_administer_min)
     select $1, s.protocol_id, $2, s.name, s.measure_kind, $3,
            s.quality_measured, s.protocol_summary, s.equipment_needed, s.time_to_administer_min
     from unnest($4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[], $10::int[])
       as s(protocol_id, name, measure_kind, quality_measured, protocol_summary, equipment_needed,
            time_to_administer_min)
     on conflict do nothing`,
    [
      organizationId,
      PROTOCOL_VERSION,
      SOURCE_REF,
      ids,
      PPBF_ASSESSMENT_PROTOCOLS.map((p) => p.name),
      PPBF_ASSESSMENT_PROTOCOLS.map((p) => p.measure_kind),
      PPBF_ASSESSMENT_PROTOCOLS.map((p) => p.quality_measured),
      PPBF_ASSESSMENT_PROTOCOLS.map((p) => p.protocol_summary),
      PPBF_ASSESSMENT_PROTOCOLS.map((p) => p.equipment_needed),
      PPBF_ASSESSMENT_PROTOCOLS.map((p) => p.time_to_administer_min),
    ],
  );

  const present = await queryOne<{ n: number }>(
    `select count(*)::int as n from pilot.assessment_protocols
     where organization_id = $1 and protocol_version = $2 and protocol_id = any($3::text[]) and active`,
    [organizationId, PROTOCOL_VERSION, ids],
  );
  if ((present?.n ?? 0) !== ids.length) {
    // Plain Error: an internal state problem, not caller-facing text.
    throw new Error('PPBF assessment protocols could not be ensured for this organization.');
  }
}

async function assertLiveAthlete(organizationId: string, athleteId: string): Promise<void> {
  const row = await queryOne<{ athlete_id: string }>(
    `select athlete_id from pilot.athletes
     where organization_id = $1 and athlete_id = $2 and deleted_at is null`,
    [organizationId, athleteId],
  );
  if (!row) {
    throw new Error('Forbidden: athlete does not belong to organization');
  }
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function parseAdministeredOn(value: unknown, today: string): string {
  if (value === undefined || value === null || value === '') return today;
  // Round-trip, because Date.parse rolls 2026-02-31 over to March 3 rather
  // than refusing it, and Postgres would then reject it as a 500.
  const parsed = typeof value === 'string' && ISO_DATE.test(value) ? new Date(`${value}T00:00:00Z`) : null;
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value || value < '2000-01-01') {
    throw new ValidationError('The test date must be a date (YYYY-MM-DD).', 'ASSESSMENT_DATE_INVALID');
  }
  if (value > today) {
    throw new ValidationError('The test date cannot be in the future.', 'ASSESSMENT_DATE_FUTURE');
  }
  return value;
}

function parseNote(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') {
    throw new ValidationError('The note must be text.', 'ASSESSMENT_NOTE_INVALID');
  }
  const note = value.trim();
  if (note.length > 500) {
    throw new ValidationError('The note is limited to 500 characters.', 'ASSESSMENT_NOTE_TOO_LONG');
  }
  return note;
}

export interface AssessmentWriter {
  organizationId: string;
  accountId: string;
  role: string;
}

export interface RecordJumpInput {
  athleteId: string;
  protocolId: unknown;
  valueCm: unknown;
  administeredOn?: unknown;
  note?: unknown;
  /** TESTPANELS-1: one press of save; sent again on a retry. Absent = an unkeyed save. */
  requestKey?: string | null;
  /** Gym-local today (YYYY-MM-DD), supplied by the caller so tests are deterministic. */
  today: string;
}

export async function recordJumpResult(writer: AssessmentWriter, input: RecordJumpInput): Promise<AssessmentHistoryEntry> {
  if (typeof input.protocolId !== 'string' || !(JUMP_PROTOCOL_IDS as readonly string[]).includes(input.protocolId)) {
    throw new ValidationError('Choose the countermovement jump or the broad jump.', 'JUMP_PROTOCOL_INVALID');
  }
  const value = typeof input.valueCm === 'number' ? Math.round(input.valueCm * 10) / 10 : Number.NaN;
  // A plausibility bound only, not a norm: it refuses a typo (a value in mm,
  // or a missing decimal point), nothing a real jump could produce.
  if (!Number.isFinite(value) || value <= 0 || value >= 500) {
    throw new ValidationError('Enter the best result in centimetres, more than 0 and under 500.', 'JUMP_VALUE_INVALID');
  }
  const administeredOn = parseAdministeredOn(input.administeredOn, input.today);
  const note = parseNote(input.note);

  await assertLiveAthlete(writer.organizationId, input.athleteId);

  const [entry] = await insertPhysicalTestRows(writer, input.athleteId, administeredOn, note, [
    { protocolId: input.protocolId, result: { value, unit: 'cm', best_of: 3 } },
  ], input.requestKey, !dateIsBlank(input.administeredOn));
  return entry;
}

/**
 * The one physical-test insert the jumps and the timed tests share: every row in ONE
 * statement, so a save is whole or not at all, and only for a live athlete of the writer's
 * organization. The live-athlete check before it and this statement's own join agree; fewer
 * rows than asked means the athlete was deleted between the two.
 */
async function insertPhysicalTestRows(
  writer: AssessmentWriter,
  athleteId: string,
  administeredOn: string,
  note: string,
  rows: ReadonlyArray<{ protocolId: string; result: Record<string, unknown> }>,
  requestKey?: string | null,
  /** False when the save named no day (36-F9): a retry then finds its rows whatever day it is now. */
  dayAsked = true,
): Promise<AssessmentHistoryEntry[]> {
  // TESTPANELS-1: a keyed save has fixed ids, so a retry finds its own rows instead of writing again.
  const keyed: ExpectedKeyedRow[] | null = requestKey
    ? rows.map((r) => ({
      assessmentId: keyedAssessmentId(writer.organizationId, requestKey, athleteId, r.protocolId, String(r.result.side ?? 'none')),
      protocolId: r.protocolId,
      result: r.result,
    }))
    : null;
  const alreadySaved = async (): Promise<AssessmentHistoryEntry[] | null> => {
    const ids = keyed ? await findKeyedSave(writer.organizationId, athleteId, dayAsked ? administeredOn : null, note, keyed) : null;
    if (!ids) return null;
    const stored = await query<AssessmentHistoryRow>(
      `select ${HISTORY_FIELDS} from pilot.assessments
        where organization_id = $1 and assessment_id = any($2::uuid[]) order by assessment_id`,
      [writer.organizationId, ids],
    );
    return stored.map(toEntry);
  };
  const prior = await alreadySaved();
  if (prior) return prior;

  const inserted = await query<AssessmentHistoryRow>(
    `insert into pilot.assessments
       (organization_id, assessment_id, athlete_id, assessor_account_id, assessment_type, result,
        protocol_id, protocol_version, administration_kind, administered_on, assessor_role, conditions_note)
     select $1, r.id::uuid, $2, $3, 'physical_test', r.result::jsonb, r.protocol_id, $4, 'ad_hoc', $5::date, $6, $7
     from unnest($8::text[], $9::text[], $10::text[]) as r(protocol_id, result, id)
     join pilot.athletes ath
       on ath.organization_id = $1 and ath.athlete_id = $2 and ath.deleted_at is null
     on conflict (organization_id, assessment_id) do nothing
     returning ${HISTORY_FIELDS}`,
    [
      writer.organizationId,
      athleteId,
      writer.accountId,
      PROTOCOL_VERSION,
      administeredOn,
      writer.role,
      note,
      rows.map((r) => r.protocolId),
      rows.map((r) => JSON.stringify(r.result)),
      keyed ? keyed.map((k) => k.assessmentId) : rows.map(() => randomUUID()),
    ],
  );
  if (inserted.length !== rows.length) {
    // A twin of this keyed save won the race: its rows are the answer.
    const twin = await alreadySaved();
    if (twin) return twin;
    throw new Error('Forbidden: athlete does not belong to organization');
  }
  return inserted.map(toEntry);
}

export interface RecordTimedTestInput {
  athleteId: string;
  protocolId: unknown;
  method: unknown;
  /** One time ({ side: 'none' }), or for the 505 one per turning foot ({ side: 'left' | 'right' }). */
  times: unknown;
  administeredOn?: unknown;
  note?: unknown;
  /** TESTPANELS-1: one press of save; sent again on a retry. Absent = an unkeyed save. */
  requestKey?: string | null;
  today: string;
}

/**
 * ATHL-1: a 10-m sprint, 505 or 4 x 10 m shuttle time for one athlete, in seconds, with how it
 * was timed. A 505 save writes one or two rows (left foot, right foot) in one statement.
 */
export async function recordTimedTestResult(
  writer: AssessmentWriter,
  input: RecordTimedTestInput,
): Promise<AssessmentHistoryEntry[]> {
  if (typeof input.protocolId !== 'string' || !(TIMED_PROTOCOL_IDS as readonly string[]).includes(input.protocolId)) {
    throw new ValidationError('Choose the 10-m sprint, the 505 or the 4 x 10 m shuttle run.', 'TIMED_PROTOCOL_INVALID');
  }
  const protocolId = input.protocolId as TimedProtocolId;
  const rules = TIMED_TEST_RULES[protocolId];
  const method = input.method;
  if (typeof method !== 'string' || !TIMING_METHODS.some((m) => m.id === method)) {
    throw new ValidationError('Choose how the time was taken.', 'TIMING_METHOD_INVALID');
  }
  if (!Array.isArray(input.times) || input.times.length === 0 || input.times.length > (rules.sided ? 2 : 1)) {
    throw new ValidationError(
      rules.sided ? 'Enter a time for the left-foot turn, the right-foot turn, or both.' : 'Enter one time.',
      'TIMED_SIDE_INVALID',
    );
  }
  const seen = new Set<string>();
  const times = input.times.map((entry) => {
    const candidate = (entry ?? {}) as { side?: unknown; seconds?: unknown };
    const side = candidate.side ?? 'none';
    const allowed = rules.sided ? ['left', 'right'] : ['none'];
    if (typeof side !== 'string' || !allowed.includes(side) || seen.has(side)) {
      throw new ValidationError(
        rules.sided ? 'Each time names the turning foot, left or right, once.' : 'This test has no turning foot.',
        'TIMED_SIDE_INVALID',
      );
    }
    seen.add(side);
    const seconds = typeof candidate.seconds === 'number' ? Math.round(candidate.seconds * 100) / 100 : Number.NaN;
    // A plausibility bound only, not a norm: it refuses a typo, nothing a real run could produce.
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds >= rules.maxSeconds) {
      throw new ValidationError(
        `Enter the time in seconds, more than 0 and under ${rules.maxSeconds}.`,
        'TIMED_VALUE_INVALID',
      );
    }
    return { side: side as TimedSide, seconds };
  });
  const administeredOn = parseAdministeredOn(input.administeredOn, input.today);
  const note = parseNote(input.note);

  await assertLiveAthlete(writer.organizationId, input.athleteId);

  return insertPhysicalTestRows(writer, input.athleteId, administeredOn, note, times.map((t) => ({
    protocolId,
    result: { value: t.seconds, unit: 's', best_of: rules.bestOf, method, side: t.side },
  })), input.requestKey, !dateIsBlank(input.administeredOn));
}

export interface RecordSkillRatingsInput {
  athleteId: string;
  ratings: unknown;
  administeredOn?: unknown;
  note?: unknown;
  today: string;
}

/**
 * One row per rated family, written in ONE statement so a coach's sheet is
 * saved whole or not at all. Families left unrated are simply absent -- an
 * unrated family is not a zero.
 */
export async function recordSkillRatings(
  writer: AssessmentWriter,
  input: RecordSkillRatingsInput,
): Promise<AssessmentHistoryEntry[]> {
  if (!Array.isArray(input.ratings) || input.ratings.length === 0) {
    throw new ValidationError('Rate at least one skill family.', 'SKILL_RATINGS_EMPTY');
  }
  const seen = new Set<string>();
  const families: SkillFamilyId[] = [];
  const levels: number[] = [];
  for (const entry of input.ratings) {
    const candidate = (entry ?? {}) as { skill_family_id?: unknown; level?: unknown };
    const familyId = candidate.skill_family_id;
    if (typeof familyId !== 'string' || !(SKILL_FAMILY_IDS as readonly string[]).includes(familyId)) {
      throw new ValidationError('A rating names an unknown skill family.', 'SKILL_FAMILY_INVALID');
    }
    if (seen.has(familyId)) {
      throw new ValidationError('Each skill family can be rated once per entry.', 'SKILL_FAMILY_DUPLICATE');
    }
    if (typeof candidate.level !== 'number' || !Number.isInteger(candidate.level) || candidate.level < 1 || candidate.level > 5) {
      throw new ValidationError('Each rating must be a whole number from 1 to 5.', 'SKILL_RATING_INVALID');
    }
    seen.add(familyId);
    families.push(familyId as SkillFamilyId);
    levels.push(candidate.level);
  }
  const administeredOn = parseAdministeredOn(input.administeredOn, input.today);
  const note = parseNote(input.note);

  await assertLiveAthlete(writer.organizationId, input.athleteId);

  const rows = await query<AssessmentHistoryRow>(
    `insert into pilot.assessments
       (organization_id, assessment_id, athlete_id, assessor_account_id, assessment_type, result,
        protocol_id, protocol_version, administration_kind, administered_on, assessor_role, conditions_note)
     select $1, gen_random_uuid(), $2, $3, 'skill_rubric',
            jsonb_build_object('level', r.level, 'scale', $4::text, 'skill_family_id', r.family_id),
            r.protocol_id, $5, 'ad_hoc', $6, $7, $8
     from unnest($9::text[], $10::text[], $11::int[]) as r(protocol_id, family_id, level)
     join pilot.athletes ath
       on ath.organization_id = $1 and ath.athlete_id = $2 and ath.deleted_at is null
     returning ${HISTORY_FIELDS}`,
    [
      writer.organizationId,
      input.athleteId,
      writer.accountId,
      SKILL_RATING_SCALE,
      PROTOCOL_VERSION,
      administeredOn,
      writer.role,
      note,
      families.map(skillRubricProtocolId),
      families,
      levels,
    ],
  );
  if (rows.length !== families.length) throw new Error('Forbidden: athlete does not belong to organization');
  return rows.map(toEntry);
}

const HISTORY_FIELDS =
  'assessment_id, protocol_id, assessment_type, result, administered_on::text as administered_on, '
  + 'assessor_role, conditions_note, created_at';

interface AssessmentHistoryRow {
  assessment_id: string;
  protocol_id: string;
  assessment_type: string;
  result: Record<string, unknown>;
  administered_on: string;
  assessor_role: string | null;
  conditions_note: string;
  created_at: string;
}

export interface AssessmentHistoryEntry {
  assessment_id: string;
  protocol_id: string;
  kind: 'jump' | 'skill_rating' | 'shuttle' | 'timed';
  administered_on: string;
  /** Jump: centimetres. Skill rating: level 1-5. Shuttle: the level reached. Timed: seconds. */
  value: number;
  /** Shuttle only: the shuttle within that level. */
  shuttle: number | null;
  skill_family_id: SkillFamilyId | null;
  assessor_role: string | null;
  note: string;
  recorded_at: string;
  /** Timed tests only (ATHL-1); absent on every other kind. */
  timing?: { method: string; side: TimedSide; best_of: number };
}

/**
 * A stored number, or NaN when nothing was stored. Number(null) and Number('')
 * are 0, which would read an empty value as a real zero (25D-F7); a stored 0
 * stays 0. NaN is what the readers already leave out.
 */
export function readStoredNumber(raw: unknown): number {
  if (raw === null || raw === undefined) return Number.NaN;
  if (typeof raw === 'string' && raw.trim() === '') return Number.NaN;
  if (typeof raw !== 'number' && typeof raw !== 'string') return Number.NaN;
  return Number(raw);
}

function toEntry(row: AssessmentHistoryRow): AssessmentHistoryEntry {
  const isJump = (JUMP_PROTOCOL_IDS as readonly string[]).includes(row.protocol_id);
  const isShuttle = row.protocol_id === SHUTTLE_PROTOCOL_ID;
  const isTimed = (TIMED_PROTOCOL_IDS as readonly string[]).includes(row.protocol_id);
  const result = row.result ?? {};
  const value = readStoredNumber(isJump || isTimed ? result.value : result.level);
  const family = typeof result.skill_family_id === 'string' ? (result.skill_family_id as SkillFamilyId) : null;
  return {
    assessment_id: row.assessment_id,
    protocol_id: row.protocol_id,
    kind: isJump ? 'jump' : isShuttle ? 'shuttle' : isTimed ? 'timed' : 'skill_rating',
    administered_on: row.administered_on,
    value,
    shuttle: isShuttle ? readStoredNumber(result.shuttle) : null,
    skill_family_id: isJump || isShuttle || isTimed ? null : family,
    assessor_role: row.assessor_role,
    note: row.conditions_note ?? '',
    recorded_at: new Date(row.created_at).toISOString(),
    ...(isTimed
      ? {
        timing: {
          method: String(result.method ?? ''),
          side: (result.side === 'left' || result.side === 'right' ? result.side : 'none') as TimedSide,
          best_of: Number(result.best_of),
        },
      }
      : {}),
  };
}

export const HISTORY_LIMIT = 500;

/**
 * ONE athlete's own jump, shuttle, timed-test and skill-rating history, newest first, at most
 * HISTORY_LIMIT entries; `truncated` says older entries exist, so a screen
 * never presents a cut list as the whole record. Only the
 * PPBF protocols above; nothing aggregated. Returns [] for a deleted or
 * foreign athlete rather than disclosing anything (the route has already
 * answered the access question with a 403).
 */
export async function listAthleteAssessmentHistory(
  organizationId: string,
  athleteId: string,
): Promise<{ entries: AssessmentHistoryEntry[]; truncated: boolean }> {
  const rows = await query<AssessmentHistoryRow>(
    `select a.assessment_id, a.protocol_id, a.assessment_type, a.result,
            a.administered_on::text as administered_on, a.assessor_role, a.conditions_note, a.created_at
     from pilot.assessments a
     join pilot.athletes ath
       on ath.organization_id = a.organization_id and ath.athlete_id = a.athlete_id
     where a.organization_id = $1
       and a.athlete_id = $2
       and ath.deleted_at is null
       and a.administered_on is not null
       and a.protocol_id = any($3::text[])
     order by a.administered_on desc, a.created_at desc
     limit $4`,
    [organizationId, athleteId, PPBF_PROTOCOL_IDS, HISTORY_LIMIT + 1],
  );
  // An entry with no stored number is left out here, so no reader (athlete or coach) gets a
  // null or a 0 in its place (25D-F7).
  const entries = rows.slice(0, HISTORY_LIMIT).map(toEntry).filter((entry) => Number.isFinite(entry.value));
  return { entries, truncated: rows.length > HISTORY_LIMIT };
}
