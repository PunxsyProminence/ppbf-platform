// SHADOW knowledge ladder writer (build item 14). Saves one athlete's standing on one behaviour, as the live stored-bar tier
// path computes it (D1: patterns/fromStore.ts -> tiers.ts), as a pattern snapshot in pilot.knowledge_ladder_snapshots, and
// records that it replaces the subject's current snapshot (pilot.knowledge_ladder_supersessions). Item 13 (#2967) made the
// tables; item 16 reads them.
//
// AN UNCHANGED STANDING WRITES NOTHING (SIA-24; App Overwatch, issue 3013, comment 8095379965, Q1 A). When the subject has
// exactly one current snapshot and it stores what this run would store in every field but the cutoff (the tier, both bars by id
// and version, the engine version, the admitted report ids, the evaluation), the answer is `unchanged`. Lists are compared
// whatever their order. A new or revised admitted report of the subject's, another bar, another engine version or a lapse is a
// change, at the same tier too; a teammate's report that leaves the stored fields as they are is not. Two current snapshots (a
// fork) still write, which closes the fork. So a current snapshot's cutoff is the first review point that found this standing,
// not the last one that checked it: nothing stores the last check. One consequence: a run at an earlier review point that
// finishes after a later one answered `unchanged` cannot see that the later one checked, and may save its own standing if that
// differs. It carries its true cutoff, and the next run replaces it.
//
// OFF BY DEFAULT: nothing is written unless PPBF_SHADOW_KNOWLEDGE_LADDER_WRITER is exactly 'true'. TWO CALLERS, and this module
// trusts both for the gym and the athlete: POST /api/pilot/coach/knowledge-ladder, staff only, which checks the role and the
// athlete and passes the session's organization; and the nightly job (knowledgeLadderSweep.ts, SIA-02), which no request
// reaches and which takes each gym's athletes from the database.
//
// THE REVIEW POINT (OD-2026-11-21-004 LL-Q2 A): the end of the last gym day that has ended, as GET behaviour-patterns reads it.
//
// EVERY SUBJECT IN A TRANSACTION OF ITS OWN (#2967, Concurrency and release gate 4). Per behaviour:
//   1. The database clock, on a pooled connection of its own.
//   2. THE READ, in one REPEATABLE READ READ ONLY transaction, so all of it is one snapshot: the evidence mark
//      (EVIDENCE_MARK), the gym's bars in force and its reports of this behaviour, through the same read and engine as GET
//      behaviour-patterns. A report inserted and deleted again between the mark and the read cannot slip in. It names no
//      athlete, so the nightly job gives several athletes of one gym and behaviour one read, with its clock and mark
//      (SharedGymRead). Step 3 checks that mark for each of them as if the read were its own, and a retry always reads again.
//   3. BEGIN ISOLATION LEVEL READ COMMITTED (named, so a different database default cannot change it); a lock timeout; the
//      subject lock first (pilot.knowledge_ladder_lock, the guards' own); the evidence mark again; the subject's current
//      pattern snapshots; then, unless the standing is unchanged, the snapshot; one supersession per current snapshot; the
//      evidence mark a third time, last before COMMIT; COMMIT. Nothing else: no report, athlete, bar, execution or review row
//      is written, and no other subject is touched. The writer opens its own connections and takes none from a caller, so a
//      report write can never share them.
//   4. FRESH OR NOTHING (#2987 reviews F1, F1-A to F1-C). If the mark under the lock or the one before COMMIT differs from the
//      read's (a report, a revision, a teammate's calibration report, a de-identification, an observer gone, a sampled window
//      opened or closed, a pose draft made, stopped or closed, a bar ratified or retired), or a current snapshot was saved after step 1's clock (another writer read
//      later evidence), the attempt is rolled back and the whole of it runs again. So an older read never replaces a newer one
//      that was saved.
//   5. Also again on 40P01 (a deadlock, e.g. with the retention purge's name scrub), 55P03 (the lock timeout), an admitted
//      report revised after the mark (the guard), or a bar ratified mid-write (the guard): up to LADDER_ATTEMPTS times. Then
//      that behaviour is `busy`; the request answers 409 "Nothing was saved" only when no behaviour was written.
//
// WHAT A SNAPSHOT RECORDS (#2987 reviews F1-A, F6, L1). An evaluation against the evidence visible to the final validation
// read: the mark read last, after the insert's guards and immediately before COMMIT, found exactly the evidence the
// evaluation was computed from (EVIDENCE_MARK is an exact comparison, not a sample). That is all it claims.
//   - It is NOT a reproducible record of every gym-wide input. It stores the subject's admitted reports, both bars by id and
//     version, the cutoff and the engine version; it does not store the calibration inputs (the teammates' reports that
//     calibrated the coaches) or the open-window and pose-draft exclusions, and later revisions and de-identifications change that set. A
//     snapshot cannot be rebuilt from the database later, from created_at or anything else.
//   - Evidence committed after that final read, or by a transaction that began earlier but committed later, is evaluated by
//     the next run. created_at and ladder_sequence order snapshots; they do not say which evidence a snapshot saw (a report's
//     created_at is its transaction's start, not its commit).
//   - A change that comes and goes between the reads (A, then B, then A again) is not seen: the snapshot records A and makes
//     no claim about B.
// Stored provenance (the calibration inputs, a stored mark) is a later decision, item 16's or a migration's; none is stored
// here.
//
// LESSON ROWS ARE REFUSED HERE while lessonRowsHeld.ts holds them (D2, D5; OD-2026-12-20-001): no athlete_lesson row at all, not
// even the unlabelled, abstaining one the database's lesson hold would take. What one would hold is lessonRow.ts's; the checks of
// it below run only when that module is replaced, which only a database test does.
//
// `evaluation` HOLDS IDS, REASON CODES AND YES/NO FLAGS ONLY (#2967 release gate 1): the per-tier shortfall codes, the withheld
// codes, the single-observer flag and the observation ids the engine listed for a person to look at. Never a number, a name, an
// account id (an account id can be an email), a note, a lesson label or a component "effect"; every id one of the snapshot's
// admitted reports. Checked on the JSON exactly as it is stored, before every insert. A lesson's holds times and one kind of number
// as well (assertLessonEvaluation).

import type { PoolClient } from 'pg';

import { addGymDays, gymDayIso, parseInstantAsGymTime } from '../../lib/gymTime';
import { readBehaviourReadingsForEvaluation } from './behaviourObservations';
import { query, readOnClient, withPoolClient, withTransaction } from './db';
import { ConflictError } from './errors';
import { LESSON_LABELS, listActiveLearningPolicies, PATTERN_TIERS, type LessonLabel, type PatternTier } from './learningPolicies';
import { LESSON_ROW_CODES, type LessonColumns, type LessonRowEvaluation, waits } from './lessonRow';
import { LESSON_ROWS_HELD } from './lessonRowsHeld';
import { admitObservations } from './patterns/evidence';
import { evaluateStoredPatternStanding, observationFromStored, standingBars, type NotEvaluatedReason } from './patterns/fromStore';
import type { PatternTierEvaluation, TierShortfall } from './patterns/tiers';
import type { PatternReasonCode } from './patterns/types';

export const KNOWLEDGE_LADDER_WRITER_ENV = 'PPBF_SHADOW_KNOWLEDGE_LADDER_WRITER';
/** Tries per subject; each try waits at most the lock timeout for any one lock. appNotes.ts and drillLibraryWithdraw.ts precedents. */
export const LADDER_ATTEMPTS = 3;
export const LADDER_LOCK_TIMEOUT_MS = 2_000;

export function isKnowledgeLadderWriterEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env[KNOWLEDGE_LADDER_WRITER_ENV] === 'true';
}

/** A broken writer invariant: a plain Error, so the route answers an opaque 500. */
export class KnowledgeLadderRefusal extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'KnowledgeLadderRefusal';
  }
}

/** The review point: the end (last millisecond, gym clock) of the last gym day that has ended. */
export function lastClosedReviewPoint(now: Date = new Date()): { reviewDate: string; asOf: string } | null {
  const reviewDate = gymDayIso(addGymDays(now, -1));
  const start = reviewDate ? parseInstantAsGymTime(`${reviewDate}T00:00:00`) : null;
  if (!reviewDate || !start || gymDayIso(start) !== reviewDate) return null;
  const next = parseInstantAsGymTime(`${gymDayIso(addGymDays(start, 1))}T00:00:00`);
  return next ? { reviewDate, asOf: new Date(next.getTime() - 1).toISOString() } : null;
}

// Every TierShortfall exactly once (a Record: tsc refuses a missing or extra word), so a new one is reviewed here first.
const SHORTFALL_CODES: Readonly<Record<TierShortfall, true>> = {
  sessions: true, coded_chances: true, share: true, contexts: true, span: true, observers: true, lapsed: true,
};
// The withheld codes tiers.ts writes (tiers.ts: VIDEO_CONTRADICTS_OBSERVER only). Any other is refused, so the write fails closed.
const WITHHELD_CODES: ReadonlySet<string> = new Set<PatternReasonCode>(['VIDEO_CONTRADICTS_OBSERVER']);
const ID_LISTS = [
  'disputedObservationIds', 'uncountedDissentObservationIds', 'heldForRulingConflictObservationIds', 'unverifiedObservationIds',
] as const;
const EVALUATION_KEYS = ['standings', 'withheld', 'singleObserver', ...ID_LISTS] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface LadderEvaluation {
  readonly standings: Readonly<Record<PatternTier, { readonly met: boolean; readonly shortfalls: readonly TierShortfall[] }>>;
  readonly withheld: readonly PatternReasonCode[];
  readonly singleObserver: boolean;
  readonly disputedObservationIds: readonly string[];
  readonly uncountedDissentObservationIds: readonly string[];
  readonly heldForRulingConflictObservationIds: readonly string[];
  readonly unverifiedObservationIds: readonly string[];
}

/** What a pattern snapshot keeps of the engine's answer: ids, codes and flags. Counts, coach pairs and account ids stay out. */
export function ladderEvaluation(evaluation: PatternTierEvaluation): LadderEvaluation {
  const standing = (tier: PatternTier) => ({ met: evaluation.standings[tier].met, shortfalls: [...evaluation.standings[tier].shortfalls] });
  return {
    standings: { emerging: standing('emerging'), pattern: standing('pattern'), established: standing('established') },
    withheld: [...evaluation.withheld],
    singleObserver: evaluation.singleObserver,
    disputedObservationIds: [...evaluation.disputed.observationIds],
    uncountedDissentObservationIds: [...evaluation.uncountedDissent.observationIds],
    heldForRulingConflictObservationIds: [...evaluation.heldForRulingConflict.observationIds],
    unverifiedObservationIds: [...evaluation.unverifiedObservationIds],
  };
}

const own = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);
function exactly(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype
    && Object.keys(value).length === keys.length && keys.every((key) => own(value, key));
}
// A dense list (a hole or an extra key is refused), every item passing.
const listOf = (value: unknown, ok: (item: unknown) => boolean) => Array.isArray(value)
  && Object.keys(value).length === value.length && value.every(ok);

/**
 * The payload restriction: exactly the shape above, every string a known code or one of the snapshot's admitted reports
 * (tiers.ts takes every listed id from them: :284, :304-306, :351, :446). Else refused.
 */
export function assertLadderEvaluation(value: unknown, admittedObservationIds: readonly string[]): asserts value is LadderEvaluation {
  const admitted = new Set(admittedObservationIds);
  const ok = exactly(value, EVALUATION_KEYS)
    && exactly(value.standings, PATTERN_TIERS)
    && PATTERN_TIERS.every((tier) => {
      const standing = (value.standings as Record<string, unknown>)[tier];
      return exactly(standing, ['met', 'shortfalls']) && typeof standing.met === 'boolean'
        && listOf(standing.shortfalls, (code) => typeof code === 'string' && own(SHORTFALL_CODES, code));
    })
    && listOf(value.withheld, (code) => typeof code === 'string' && WITHHELD_CODES.has(code))
    && typeof value.singleObserver === 'boolean'
    && ID_LISTS.every((key) => listOf(value[key], (id) => typeof id === 'string' && UUID.test(id) && admitted.has(id)));
  if (!ok) throw new KnowledgeLadderRefusal('KNOWLEDGE_LADDER_EVALUATION_NOT_IDS_AND_CODES');
}

const SAID_KEYS = ['standing', 'datesMoved', 'reasons', 'about', 'steps', 'takenBack', 'watchEnded', 'relapsed'] as const;
const LESSON_KEYS = [...SAID_KEYS, 'look', 'judgedUnder', 'labelled', 'patternEstablishedWhenBegun', 'alsoWithheld', 'takeBacks'] as const;
const oneOf = (...words: string[]) => (value: unknown) => typeof value === 'string' && words.includes(value);
const isUuid = (value: unknown) => typeof value === 'string' && UUID.test(value);
const isId = (value: unknown) => typeof value === 'string' && /^\S+$/.test(value);
const isCode = (value: unknown) => typeof value === 'string' && LESSON_ROW_CODES.has(value);
/** A full instant in the one spelling toISOString gives, so no other text passes for a time. */
const isTime = (value: unknown) => typeof value === 'string' && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value;
/** Exactly these fields, and `datesMoved` only as the mark it is. */
const marked = (value: unknown, keys: readonly string[]): value is Record<string, unknown> => (
  exactly(value, keys) || (exactly(value, [...keys, 'datesMoved']) && value.datesMoved === true));
const isTakeBack = (value: unknown, ...more: string[]): value is Record<string, unknown> => marked(value, ['rule', 'week', 'at', 'sessionId', ...more])
  && (value.rule === 'FAULTS_IN_A_ROW' ? value.week === null : value.rule === 'EFFECT_RULE_FAILS' && Number.isInteger(value.week) && Number(value.week) > 0)
  && isTime(value.at) && isId(value.sessionId);
const isSaid = (value: Record<string, unknown>) => oneOf('standing', 'no_label', 'taken_back', 'watch_ended', 'refused', 'not_answered')(value.standing)
  && typeof value.datesMoved === 'boolean' && listOf(value.reasons, isCode) && listOf(value.about, isId) && listOf(value.relapsed, isId)
  && listOf(value.steps, (step) => exactly(step, ['state', 'demonstrations', 'reasons']) && oneOf('reached', 'not_enough_yet', 'not_reached')(step.state)
    && listOf(step.demonstrations, isId) && listOf(step.reasons, isCode))
  && listOf(value.takenBack, (each) => isTakeBack(each))
  // What a standing goes with (lessonRow.ts): every step, unless nothing is said of a label, then why; and what took it back or ended it.
  && (value.standing === 'refused' || value.standing === 'not_answered' ? (value.steps as unknown[]).length === 0 && (value.reasons as unknown[]).length > 0
    : (value.steps as unknown[]).length === LESSON_LABELS.length && (value.reasons as unknown[]).length === 0
      && (value.standing === 'no_label') === (value.steps as LessonRowEvaluation['steps']).every((step) => step.state !== 'reached'))
  && (value.standing === 'taken_back') === ((value.takenBack as unknown[]).length > 0)
  && (value.watchEnded !== null ? value.standing === 'watch_ended' || value.standing === 'taken_back' : value.standing !== 'watch_ended')
  && (value.watchEnded === null || (exactly(value.watchEnded, ['reason', 'at'])
    && (value.watchEnded.reason === 'WATCH_ENDED_BY_NEXT_LESSON' ? isTime(value.watchEnded.at)
      : value.watchEnded.reason === 'OTHER_LESSON_START_UNKNOWN' && value.watchEnded.at === null)));

/**
 * The same restriction for a lesson's row: exactly the shape lessonRow.ts gives, every string a known code, a time or an id, and one
 * kind of number, the follow-up week a take-back was read at (Q7 A). No rate, p-value, name, note or label word. Whether the ids are
 * this athlete's own is the database's to say (LESSON_NAMES_OTHERS).
 */
export function assertLessonEvaluation(value: unknown): asserts value is LessonRowEvaluation {
  const ok = exactly(value, LESSON_KEYS) && isSaid(value) && typeof value.labelled === 'boolean' && typeof value.patternEstablishedWhenBegun === 'boolean'
    && (value.look === null || (exactly(value.look, ['at', 'baselineFrom']) && isTime(value.look.at) && isTime(value.look.baselineFrom)))
    && exactly(value.judgedUnder, ['lesson', 'pattern', 'calibration']) && isUuid(value.judgedUnder.lesson)
    && [value.judgedUnder.pattern, value.judgedUnder.calibration].every((id) => id === null || isUuid(id))
    && listOf(value.alsoWithheld, (each) => exactly(each, SAID_KEYS) && isSaid(each))
    && listOf(value.takeBacks, (each) => isTakeBack(each, 'restedOn') && listOf(each.restedOn, (one) => marked(one, ['observationId', 'sessionId', 'counted'])
      && isUuid(one.observationId) && isId(one.sessionId) && typeof one.counted === 'boolean') && (each.restedOn as unknown[]).length > 0);
  if (!ok) throw new KnowledgeLadderRefusal('KNOWLEDGE_LADDER_EVALUATION_NOT_IDS_AND_CODES');
}

// Whether a lesson's evaluation names anything that is not this athlete's own: a report of the behaviour under another session, a
// session none of them is of, another's lesson, or a bar of another gym. A take-back keeps the reports it rested on, so one revised
// since is named too (F3, #3005 comment 8149339760), and so is one de-identified since (N1, 8150056638): the table's own check of the
// admitted ids would refuse both. Nothing says whose a de-identified report was, so any of this gym and behaviour passes for the athlete's.
const LESSON_NAMES_OTHERS = `with own as (select o.observation_id, o.session_key from pilot.behaviour_observations o
    where o.organization_id = $1 and (o.athlete_id = $2 or o.deidentified_at is not null) and o.behaviour_key = $3)
  select exists (select 1 from unnest($4::uuid[], $5::text[]) as named(observation_id, session_key)
                  where not exists (select 1 from own where own.observation_id = named.observation_id and own.session_key = named.session_key))
      or exists (select 1 from unnest($6::text[]) as named(session_key) where named.session_key not in (select own.session_key from own))
      or exists (select 1 from unnest($7::text[]) as named(execution_id) where not exists (select 1 from pilot.intervention_executions e
                  where e.organization_id = $1 and e.athlete_id = $2 and e.execution_id = named.execution_id))
      or exists (select 1 from unnest($8::uuid[]) as named(policy_id) where named.policy_id is not null and not exists (select 1 from pilot.learning_policies p
                  where p.organization_id = $1 and p.policy_id = named.policy_id)) as others`;

/**
 * The one label a lesson's evaluation lets its row carry, or null (F2; 8300803865): the strongest step reached, only while it stands by
 * every answer, at a look, and only under the bars the row's own columns name. The pattern's bar is the table's to check.
 */
function labelOf({ standing, labelled, look, patternEstablishedWhenBegun, alsoWithheld, steps, judgedUnder }: LessonRowEvaluation, row: LadderSnapshotRow): LessonLabel | null {
  const stands = standing === 'standing' && labelled && look !== null && patternEstablishedWhenBegun && alsoWithheld.length === 0
    && judgedUnder.lesson === row.policyId && judgedUnder.calibration === row.calibrationPolicyId;
  return stands ? LESSON_LABELS[steps.map((step) => step.state).lastIndexOf('reached')] ?? null : null;
}

/** Refuses a lesson row that says more than its answer, or names what is not this athlete's. */
async function assertLessonRow(client: Pick<PoolClient, 'query'>, row: LadderSnapshotRow, lesson: LessonColumns, evaluation: unknown): Promise<void> {
  assertLessonEvaluation(evaluation);
  const { judgedUnder: bars, takeBacks } = evaluation;
  const answers = [evaluation, ...evaluation.alsoWithheld];
  // A row with no answer holds why and the take-backs, and nothing of a look.
  const saysMore = evaluation.standing === 'not_answered' && (row.admittedObservationIds.length > 0 || (waits(evaluation) && evaluation.alsoWithheld.length > 0)
    || [evaluation.look, lesson.outcomeId, lesson.patternSnapshotId, lesson.verdicts].some((each) => each !== null));
  const readings = new Map(takeBacks.flatMap((each) => each.restedOn).map((one) => [JSON.stringify([one.observationId, one.sessionId]), one]));
  const [{ others }] = (await client.query<{ others: boolean }>(LESSON_NAMES_OTHERS, [
    row.organizationId, row.athleteId, row.behaviourKey, [...readings.values()].map((one) => one.observationId), [...readings.values()].map((one) => one.sessionId),
    [...takeBacks, ...answers.flatMap((each) => each.takenBack)].map((each) => each.sessionId),
    answers.flatMap((each) => [...each.about, ...each.relapsed, ...each.steps.flatMap((step) => step.demonstrations)]),
    [bars.lesson, bars.pattern, bars.calibration],
  ])).rows;
  if (others || saysMore || (lesson.label !== null && lesson.label !== labelOf(evaluation, row))) throw new KnowledgeLadderRefusal('KNOWLEDGE_LADDER_LESSON_ROW_NOT_ITS_ANSWER');
}

/** One row of pilot.knowledge_ladder_snapshots, every column the writer may set. */
export interface LadderSnapshotRow {
  readonly organizationId: string;
  readonly athleteId: string;
  readonly behaviourKey: string;
  readonly policyKind: 'pattern_formation' | 'athlete_lesson';
  readonly policyId: string;
  readonly policyVersion: number;
  readonly calibrationPolicyId: string | null;
  readonly calibrationPolicyVersion: number | null;
  readonly evidenceCutoff: string;
  readonly algorithmVersion: string;
  readonly admittedObservationIds: readonly string[];
  readonly tier: PatternTier | null;
  /** A lesson's columns: refused while lesson rows are held (see insertLadderSnapshot). */
  readonly lesson: LessonColumns | null;
  readonly evaluation: unknown;
}

const INSERT_SNAPSHOT = `insert into pilot.knowledge_ladder_snapshots (organization_id, athlete_id, behaviour_key, policy_kind, policy_id,
    policy_version, calibration_policy_id, calibration_policy_version, evidence_cutoff, algorithm_version, admitted_observation_ids, tier,
    intervention_id, outcome_id, pattern_snapshot_id, lesson_label, ruling_c_verdict, mann_whitney_nap_verdict, dual_criterion_verdict,
    evaluation)
  values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::uuid[], $12, $13, $14, $15, $16, $17, $18, $19, $20::jsonb)
  returning snapshot_id`;

/**
 * The hold. The one insert asks it first, and the lesson saving before it writes, in a dry run too, so that both answer alike (L3). It
 * is the writer's own: without it the database's hold would take an unlabelled lesson row whose ruling C verdict abstains (#2967).
 */
export function isHeldLessonRow({ policyKind, lesson }: Pick<LadderSnapshotRow, 'policyKind' | 'lesson'>): boolean {
  return LESSON_ROWS_HELD && (policyKind !== 'pattern_formation' || lesson !== null);
}

/**
 * Inserts one snapshot on a client already inside the ladder transaction, and returns the id the database gave it. Refused
 * before any SQL: every lesson row while lesson rows are held (lessonRowsHeld.ts, D2 and D5: nothing about a lesson is saved,
 * including the component verdicts the database's hold does not check on their own), and an evaluation that is not ids and codes
 * only. The evaluation is serialized once and the check reads that JSON back, so what is checked is what is stored (a toJSON or a
 * hole cannot slip past it).
 */
export async function insertLadderSnapshot(client: Pick<PoolClient, 'query'>, row: LadderSnapshotRow): Promise<string> {
  const { policyKind, lesson } = row;
  if (isHeldLessonRow({ policyKind, lesson })) throw new KnowledgeLadderRefusal('KNOWLEDGE_LADDER_LESSON_ROWS_HELD');
  const json: unknown = JSON.stringify(row.evaluation);
  if (typeof json !== 'string') throw new KnowledgeLadderRefusal('KNOWLEDGE_LADDER_EVALUATION_NOT_IDS_AND_CODES');
  if (lesson) await assertLessonRow(client, row, lesson, JSON.parse(json));
  else assertLadderEvaluation(JSON.parse(json), row.admittedObservationIds);
  const result = await client.query<{ snapshot_id: string }>(INSERT_SNAPSHOT, [
    row.organizationId, row.athleteId, row.behaviourKey, policyKind, row.policyId, row.policyVersion, row.calibrationPolicyId,
    row.calibrationPolicyVersion, row.evidenceCutoff, row.algorithmVersion, [...row.admittedObservationIds], row.tier,
    lesson?.interventionId ?? null, lesson?.outcomeId ?? null, lesson?.patternSnapshotId ?? null, lesson?.label ?? null,
    lesson?.verdicts?.rulingC ?? null, lesson?.verdicts?.mannWhitneyNap ?? null, lesson?.verdicts?.dualCriterion ?? null,
    json,
  ]);
  return result.rows[0].snapshot_id;
}

// The subject's current pattern snapshots (none names them replaced), read under the subject lock: whether one was taken at a
// later review point than this write's, whether one was saved after this write's evidence read began (created_at is the
// clock time the guard sets under the subject lock, knowledge_ladder migration:228-230), and the standing it stores, under
// LadderSnapshotRow's names (sameStanding).
const CURRENT_SNAPSHOTS = `select s.snapshot_id, s.evidence_cutoff > $4::timestamptz as later, s.created_at >= $5::timestamptz as newer,
         s.policy_id as "policyId", s.policy_version as "policyVersion", s.calibration_policy_id as "calibrationPolicyId",
         s.calibration_policy_version as "calibrationPolicyVersion", s.algorithm_version as "algorithmVersion",
         s.admitted_observation_ids as "admittedObservationIds", s.tier, s.evaluation
    from pilot.knowledge_ladder_snapshots s
   where s.organization_id = $1 and s.athlete_id = $2 and s.behaviour_key = $3 and s.policy_kind = 'pattern_formation'
     and not exists (select 1 from pilot.knowledge_ladder_supersessions x
                      where x.organization_id = s.organization_id and x.superseded_snapshot_id = s.snapshot_id)
   order by s.ladder_sequence`;
const SUPERSEDE = `insert into pilot.knowledge_ladder_supersessions (organization_id, superseded_snapshot_id, superseding_snapshot_id)
  values ($1, $2, $3)`;

/** Inserts a snapshot in the place of these current ones, on a client already inside the ladder transaction. */
export async function replaceLadderSnapshots(client: Pick<PoolClient, 'query'>, row: LadderSnapshotRow, current: readonly string[]): Promise<void> {
  const snapshotId = await insertLadderSnapshot(client, row);
  for (const earlier of current) await client.query(SUPERSEDE, [row.organizationId, earlier, snapshotId]);
}

/** What a snapshot says of its subject: every stored field but the subject, the cutoff and a lesson's columns (always null here). */
type StoredStanding = Omit<LadderSnapshotRow, 'organizationId' | 'athleteId' | 'behaviourKey' | 'policyKind' | 'evidenceCutoff' | 'lesson'>;
interface CurrentSnapshot extends StoredStanding { readonly snapshot_id: string; readonly later: boolean; readonly newer: boolean }

/** One text per value, whatever the order of its keys (jsonb keeps its own) and of its lists (each is a set of ids or codes). */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).sort().join(',')}]`;
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined';
  return `{${Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).sort().join(',')}}`;
}

/** Whether the current snapshot already stores what this row would. A field added to LadderSnapshotRow must be named here (tsc). */
function sameStanding(current: StoredStanding, row: StoredStanding): boolean {
  const text = (from: StoredStanding) => {
    const standing: Record<keyof StoredStanding, unknown> = {
      policyId: from.policyId, policyVersion: from.policyVersion,
      calibrationPolicyId: from.calibrationPolicyId, calibrationPolicyVersion: from.calibrationPolicyVersion,
      algorithmVersion: from.algorithmVersion, admittedObservationIds: from.admittedObservationIds, tier: from.tier, evaluation: from.evaluation,
    };
    return canonical(standing);
  };
  return text(current) === text(row);
}

/** `would_write` is a dry run's `written`. */
export type LadderWriteOutcome = 'written' | 'would_write' | 'unchanged' | 'no_readings' | 'later_review_point_stands' | 'busy';
export interface LadderWrite {
  readonly behaviourKey: string;
  readonly outcome: LadderWriteOutcome;
  /** How many current snapshots this one replaced (or, in a dry run, would replace). */
  readonly superseded: number;
}

export interface LadderWriterOptions {
  readonly env?: Record<string, string | undefined>;
  readonly lockTimeoutMs?: number;
  /** Evaluate and check as usual, in a READ ONLY transaction, and answer `would_write` where a snapshot would be saved. */
  readonly dryRun?: boolean;
  /** One holder for the calls of one run: the first try of a subject uses the read in it when it is of the same gym, behaviour and cutoff. */
  readonly shared?: SharedGymRead;
  /** For tests: inside the read's snapshot, after the evidence mark, before the bars and the reports are read. */
  readonly afterFirstMark?: (attempt: number) => Promise<void> | void;
  /** For tests: after the evidence read, before the ladder transaction begins. */
  readonly beforeTransaction?: (attempt: number) => Promise<void> | void;
  /** For tests: under the subject lock, after the freshness checks, before the snapshot insert. */
  readonly beforeInsert?: (attempt: number) => Promise<void> | void;
  /** For tests: after the last evidence mark, immediately before COMMIT (the remaining window). */
  readonly beforeCommit?: (attempt: number) => Promise<void> | void;
  /** For tests: after a try that will be tried again, with the reason. */
  readonly onRetry?: (attempt: number, reason: string) => Promise<void> | void;
}

/** Steps 1 and 2 for one gym, behaviour and cutoff. */
interface GymRead {
  readonly key: string;
  readonly readAt: string;
  readonly markSql: string;
  readonly mark: string;
  readonly activePolicies: Awaited<ReturnType<typeof listActiveLearningPolicies>>;
  readonly gymReadings: Awaited<ReturnType<typeof readBehaviourReadingsForEvaluation>>;
}
export interface SharedGymRead { read: GymRead | null }

interface Subject { readonly organizationId: string; readonly athleteId: string; readonly behaviourKey: string; readonly asOf: string }

// What the evaluation depends on, as one string, read three times: in the read's snapshot, under the subject lock, and last
// before COMMIT. An EXACT comparison (#2987 review F7): each part is its row count and the SHA-256 of its rows in a canonical
// order, each row a JSON array (so no two different row lists give the same text). sha256() is core PostgreSQL (11 and later;
// production and staging run 16.15, docs/current/CAPDEL_PLAN.md:66-70), no extension. Four parts:
//   REPORTS: the effective evidence, as readBehaviourReadingsForEvaluation projects it (behaviourObservations.ts) and the
//   engine admits it: every report of this behaviour in this gym, every athlete's (the subject's own and the teammates' that
//   calibrate the coaches: tiers.ts admits both at asOf, :284 and admitCalibrationReadings), observed by the cutoff, not
//   de-identified, and not replaced by a revision, whenever that revision was observed (the read's anti-join has no cutoff:
//   a revision observed later still takes its report out). Each row is its observation_id and observer_account_id, in
//   observation_id order. That pair IS the row as the read returns it: while a report is counted, nothing else of it can
//   change. The update guard (learning_loop migration:203-242) lets only three updates through: the observer's foreign-key
//   set-null, the purge's de-identification (which takes the report out of this set) and the note scrub (the engine reads
//   no note); a direct delete is refused (:196-199). The pg test pins this: every other column the read returns is refused.
//   (Hashing every column instead measured 69.7 ms against 25.7 ms at 20,068 reports.) observed_at never changes, so the
//   cutoff holds a report in or out for good, and a report of today (after the review point) moves nothing. A pose draft's tap
//   carries its film's time, so it can move this part while its draft still hides it: another read of the same standing, or `busy`.
//   WINDOWS: the behaviour's sampled windows, as openWindowEpisodes reads them: window_id, chances and whether it is still
//   open, in window_id order (behaviour_sample_windows migration:28-32).
//   BARS: the gym's pattern and calibration bars in force, by kind, id and version, or none (learningPolicies.ts
//   listActiveLearningPolicies); a bar row changes only from active to superseded (learning_loop migration:398-405).
//   DRAFTS: the behaviour's pose drafts: draft_id, whether it is still open and whether it has stopped, in draft_id order.
//   Closing one lets its taps count (openDraftEpisodes) and changes no report, so REPORTS alone would not move.
const digest = (row: string, order: string) => `count(*) || '/' || encode(sha256(convert_to(coalesce(
         string_agg(array_to_json(array[${row}])::text, ',' order by ${order}), ''), 'UTF8')), 'hex')`;
const REPORTS_MARK = `(select ${digest('o.observation_id::text, o.observer_account_id', 'o.observation_id')}
     from pilot.behaviour_observations o
    where o.organization_id = $1 and o.behaviour_key = $2 and o.observed_at <= $3::timestamptz and o.deidentified_at is null
      and not exists (select 1 from pilot.behaviour_observations s
                       where s.organization_id = o.organization_id and s.supersedes_observation_id = o.observation_id))`;
const WINDOWS_MARK = `(select ${digest('w.window_id::text, w.chances::text, (w.closed_at is null)::text', 'w.window_id')}
     from pilot.behaviour_observations_windows w where w.organization_id = $1 and w.behaviour_key = $2)`;
const BARS_MARK = `(select coalesce(string_agg(p.policy_kind || ':' || p.policy_id || ':' || p.version, ',' order by p.policy_kind), 'no bars')
     from pilot.learning_policies p
    where p.organization_id = $1 and p.status = 'active' and p.policy_kind in ('pattern_formation', 'observer_calibration'))`;
const DRAFTS_MARK = `(select ${digest('d.draft_id::text, (d.closed_at is null)::text, (d.stopped_at is not null)::text', 'd.draft_id')}
     from pilot.behaviour_observations_drafts d where d.organization_id = $1 and d.behaviour_key = $2)`;
/** The mark's one statement ($1 gym, $2 behaviour, $3 cutoff); exported for the pg test, which recomputes it independently. */
export const EVIDENCE_MARK = (windows: boolean, drafts: boolean) => `select ${REPORTS_MARK} || '|' || ${windows ? WINDOWS_MARK : "'no windows'"} || '|' || ${BARS_MARK}
     || '|' || ${drafts ? DRAFTS_MARK : "'no drafts'"} as mark`;
// The database clock before the read's snapshot, in ISO 8601 UTC to the microsecond (a JS Date would drop the microseconds; ISO
// reads back the same under any DateStyle).
const READ_CLOCK = `select to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as read_at`;
// Whether the windows and the drafts tables are applied: the first statement of the read.
const TAP_TABLES = `select to_regclass('pilot.behaviour_observations_windows') is not null as windows,
         to_regclass('pilot.behaviour_observations_drafts') is not null as drafts`;

/** A deadlock, or a lock not had in time. */
export const isLockFailure = (error: unknown): boolean => ['40P01', '55P03'].includes((error as { code?: string } | null)?.code ?? '');

/** A freshness check failed under the subject lock: the attempt is rolled back, and the whole of it runs again. */
export class LadderRetry extends Error {
  constructor(readonly reason: 'evidence_moved' | 'newer_snapshot') {
    super(reason);
  }
}

// The guard's refusals that a fresh read can cure: an admitted report revised after the mark, a bar ratified mid-write.
const GUARD_RETRIES = new Set(['pilot_knowledge_ladder_snapshots_admitted_evidence', 'pilot_knowledge_ladder_snapshots_bar_in_force']);
function retryReason(error: unknown): string | null {
  if (error instanceof LadderRetry) return error.reason;
  const { code, constraint } = (error ?? {}) as { code?: unknown; constraint?: unknown };
  if (isLockFailure(error)) return String(code);
  return code === '23514' && typeof constraint === 'string' && GUARD_RETRIES.has(constraint) ? constraint : null;
}

/**
 * Each tier-engine version and the SHA-256 of the source it names: the patterns/ files fromStore.ts reaches, lib/gymTime.ts;
 * in learningPolicies.ts PATTERN_TIERS, the bar shapes and barFor, and which bars are in force (FIELDS,
 * listActiveLearningPolicies); in behaviourObservations.ts the window episode ids (uuidV5, WINDOW_EPISODE_NAMESPACE,
 * windowEpisodeId) and the evidence read (openWindowEpisodes, openDraftEpisodes, readBehaviourReadingsForEvaluation).
 * knowledgeLadderWriter.test.ts computes it and fails until the current version names the current hash. APPEND-ONLY: a
 * changed engine is a new version, never a new hash for an old one (the test pins the history). The saved algorithm_version
 * carries the hash's first 12 hex digits, so two engines can never share one. (Not the release commit: the release stamp the
 * deploy sets is never read by the app; see DEPLOYMENT_ONLY in environmentInventory.workflow.test.ts.)
 */
export const PATTERN_ENGINE_FINGERPRINTS: Readonly<Record<string, string>> = Object.freeze({
  'tiers@1': '913bc51a03115b782cddd000ab4f5103142332cd4513ce3b49d44472c987cc44',
  // The same engine; the fingerprint now covers more of what it runs (#2987 review F3, round 2).
  'tiers@2': 'e53359a4dc9bedba4bb487de8df65ecee28de9b649d320946ae8bb835b66f9c0',
  // A pair in full agreement keeps the standing of its last window in which kappa had a value (SIA-20 ruling).
  'tiers@3': 'b7d7ac8229beea030b6fd57c721fe9edcba6fb00dbc7f0fcd5b3814d495fc05e',
  // A tap in a pose draft that is not closed is left out of the evidence read (ALGO-POSE-SLICE-3A).
  'tiers@4': '4276b3dddfd816ae50b3cf604ab42c2adc1de7cab910fb82a9ed6f4fe5bca265',
  // Chances at one instant keep one order, and the latest misses are counted an instant at a time (ALGO-TIER-TIES).
  'tiers@5': '42bcc329b869402bf5bbb0551486a0ec9dfff0bbd1007bc3a0c14fda183c7afb',
});
export const PATTERN_ENGINE_VERSION = 'tiers@5';
export const PATTERN_ALGORITHM_VERSION = `${PATTERN_ENGINE_VERSION}+${PATTERN_ENGINE_FINGERPRINTS[PATTERN_ENGINE_VERSION].slice(0, 12)}`;

/**
 * The same for the lesson judging and the reads that feed it (L4, #3005 comment 8149984042; design section 8d): every file
 * lessonJudgement.ts and lessonLedgerInputs.ts reach, lessonRow.ts, the reads in lessonEvaluator.ts, and the parts of the shared files named in
 * knowledgeLadderWriter.test.ts, which computes it. APPEND-ONLY, as above.
 */
export const LESSON_ENGINE_FINGERPRINTS: Readonly<Record<string, string>> = Object.freeze({
  'lessons@1': '2a0e69b1e5daf5c1f5780b964d849f7ef840cfcdbca38ad6f9c30b74c98645ce',
  // A judging can be stopped, and a row can say that it was (TIME_LIMIT). A lesson once given a label is watched on while its review is missing.
  'lessons@2': '548246435a9d998d5914c7610ed866be700bc75fdee81b75920e44a2f7c56787',
  // The search for the day a pattern was reached ends at the first saved one, and the judging counts its answers. No answer changes.
  'lessons@3': '9068eda36abb05208f01bf224635918bc1e060df199ad99610478cc60c2c93ff',
});
export const LESSON_ENGINE_VERSION = 'lessons@3';
export const LESSON_ALGORITHM_VERSION = `${LESSON_ENGINE_VERSION}+${LESSON_ENGINE_FINGERPRINTS[LESSON_ENGINE_VERSION].slice(0, 12)}`;

// A connection lost while it is borrowed is an 'error' event on the client, and unheard that ends the process (gapStartDay.ts
// settledTransaction). Heard here, the statement fails instead, so the nightly job loses one athlete and behaviour, not the run.
export async function hearing<T>(borrow: typeof withPoolClient, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const heard = () => {};
  let held: PoolClient | null = null;
  try {
    return await borrow(async (client) => {
      held = client;
      client.on('error', heard);
      return fn(client);
    });
  } finally {
    (held as PoolClient | null)?.off('error', heard);
  }
}

async function readGym(subject: Subject, cutoff: string, key: string, attempt: number, options: LadderWriterOptions): Promise<GymRead> {
  const [{ read_at: readAt }] = await query<{ read_at: string }>(READ_CLOCK);
  return hearing(withTransaction, async (client) => {
    await client.query('set transaction isolation level repeatable read, read only');
    const [{ windows, drafts }] = (await client.query<{ windows: boolean; drafts: boolean }>(TAP_TABLES)).rows;
    const markSql = EVIDENCE_MARK(windows, drafts);
    const [{ mark }] = (await client.query<{ mark: string }>(markSql, [subject.organizationId, subject.behaviourKey, cutoff])).rows;
    await options.afterFirstMark?.(attempt);
    const activePolicies = await readOnClient(client, () => listActiveLearningPolicies(subject.organizationId));
    const gymReadings = standingBars(activePolicies).notEvaluated === null
      ? await readBehaviourReadingsForEvaluation(client, subject.organizationId, subject.behaviourKey)
      : [];
    return { key, readAt, markSql, mark, activePolicies, gymReadings };
  });
}

/**
 * The cutoff of a row judged as of `asOf`, a millisecond. A stored report time can carry microseconds the engine's read drops, so the
 * cutoff runs to the end of asOf's millisecond: every report the engine admitted is at or before it, as the guard checks.
 */
export const ladderCutoff = (asOf: string): string => new Date(asOf).toISOString().replace(/Z$/, '999Z');

async function attemptSubject(subject: Subject, attempt: number, options: LadderWriterOptions): Promise<LadderWrite | { notEvaluated: NotEvaluatedReason }> {
  const cutoff = ladderCutoff(subject.asOf);
  const markParams = [subject.organizationId, subject.behaviourKey, cutoff];
  const key = JSON.stringify(markParams);
  const held = attempt === 1 ? options.shared?.read : null;
  const read = held?.key === key ? held : await readGym(subject, cutoff, key, attempt, options);
  if (options.shared) options.shared.read = read;
  const { readAt, markSql, mark, activePolicies, gymReadings } = read;
  const standing = evaluateStoredPatternStanding({ ...subject, activePolicies, gymReadings });
  if (!standing.evaluation || !standing.bars.pattern) return { notEvaluated: standing.notEvaluated ?? 'no_pattern_bar_in_force' };
  // The reports the engine admitted (tiers.ts admits these: this athlete's, of this behaviour, at asOf; fromStore.ts).
  const admitted = admitObservations(
    { organizationId: subject.organizationId, athleteId: subject.athleteId, behaviourKey: subject.behaviourKey },
    gymReadings.filter((row) => row.behaviour_key === subject.behaviourKey && row.athlete_id === subject.athleteId).map(observationFromStored),
    subject.asOf,
  ).admitted.map((reading) => reading.observationId);
  const row: LadderSnapshotRow = {
    organizationId: subject.organizationId,
    athleteId: subject.athleteId,
    behaviourKey: subject.behaviourKey,
    policyKind: 'pattern_formation',
    policyId: standing.bars.pattern.policyId,
    policyVersion: standing.bars.pattern.version,
    calibrationPolicyId: standing.bars.calibration?.policyId ?? null,
    calibrationPolicyVersion: standing.bars.calibration?.version ?? null,
    evidenceCutoff: cutoff,
    algorithmVersion: PATTERN_ALGORITHM_VERSION,
    admittedObservationIds: admitted,
    tier: standing.evaluation.tier,
    lesson: null,
    evaluation: ladderEvaluation(standing.evaluation),
  };
  const lockTimeoutMs = options.lockTimeoutMs ?? LADDER_LOCK_TIMEOUT_MS;
  if (!Number.isInteger(lockTimeoutMs) || lockTimeoutMs < 1) throw new KnowledgeLadderRefusal('KNOWLEDGE_LADDER_LOCK_TIMEOUT_INVALID');
  await options.beforeTransaction?.(attempt);

  return hearing(withPoolClient, async (client) => {
    await client.query(`begin isolation level read committed${options.dryRun ? ' read only' : ''}`);
    try {
      await client.query(`set local lock_timeout = '${lockTimeoutMs}ms'`);
      await client.query('select pilot.knowledge_ladder_lock($1, $2, $3)', [subject.organizationId, subject.athleteId, subject.behaviourKey]);
      const [fresh] = (await client.query<{ mark: string }>(markSql, markParams)).rows;
      const current = (await client.query<CurrentSnapshot>(
        CURRENT_SNAPSHOTS, [subject.organizationId, subject.athleteId, subject.behaviourKey, cutoff, readAt],
      )).rows;
      let write: LadderWrite;
      if (current.some((snapshot) => snapshot.later)) {
        write = { behaviourKey: subject.behaviourKey, outcome: 'later_review_point_stands', superseded: 0 };
      } else if (fresh.mark !== mark) {
        throw new LadderRetry('evidence_moved');
      } else if (current.some((snapshot) => snapshot.newer)) {
        throw new LadderRetry('newer_snapshot');
      } else if (admitted.length === 0 && current.length === 0) {
        write = { behaviourKey: subject.behaviourKey, outcome: 'no_readings', superseded: 0 };
      } else if (current.length === 1 && sameStanding(current[0], row)) {
        write = { behaviourKey: subject.behaviourKey, outcome: 'unchanged', superseded: 0 };
      } else if (options.dryRun) {
        write = { behaviourKey: subject.behaviourKey, outcome: 'would_write', superseded: current.length };
      } else {
        await options.beforeInsert?.(attempt);
        const snapshotId = await insertLadderSnapshot(client, row);
        for (const earlier of current) await client.query(SUPERSEDE, [subject.organizationId, earlier.snapshot_id, snapshotId]);
        // The final validation read, after the insert's guards and immediately before COMMIT (F1-A): evidence that differs from
        // the read's, the insert's own wait for the guards included, rolls the attempt back. What this read did not see is the
        // next run's (WHAT A SNAPSHOT RECORDS, above).
        const [last] = (await client.query<{ mark: string }>(markSql, markParams)).rows;
        if (last.mark !== mark) throw new LadderRetry('evidence_moved');
        write = { behaviourKey: subject.behaviourKey, outcome: 'written', superseded: current.length };
        await options.beforeCommit?.(attempt);
      }
      await client.query('commit');
      return write;
    } catch (error) {
      await client.query('rollback').catch(() => undefined);
      throw error;
    }
  });
}

async function writeSubject(subject: Subject, options: LadderWriterOptions): Promise<LadderWrite | { notEvaluated: NotEvaluatedReason }> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await attemptSubject(subject, attempt, options);
    } catch (error) {
      const reason = retryReason(error);
      if (!reason) throw error;
      if (attempt >= LADDER_ATTEMPTS) return { behaviourKey: subject.behaviourKey, outcome: 'busy', superseded: 0 };
      await options.onRetry?.(attempt, reason);
    }
  }
}

/** Busy and nothing written: a 409 that says so. Anything written: each behaviour's outcome, busy ones included. */
function finish(notEvaluated: NotEvaluatedReason | null, writes: LadderWrite[]) {
  if (writes.some((write) => write.outcome === 'busy') && !writes.some((write) => write.outcome === 'written')) {
    throw new ConflictError("This athlete's reports are being changed right now. Nothing was saved; try again in a moment.", 'KNOWLEDGE_LADDER_BUSY');
  }
  return { notEvaluated, writes };
}

/**
 * Saves the standing of one athlete on each behaviour named, at asOf, one behaviour after another, each in its own
 * transaction; a standing the current snapshot already stores is `unchanged` and not saved again. With no pattern bar in force
 * (or an unreadable bar) nothing is evaluated or written, and the reason is returned.
 */
export async function writePatternSnapshots(
  input: { organizationId: string; athleteId: string; behaviourKeys: readonly string[]; asOf: string },
  options: LadderWriterOptions = {},
): Promise<{ notEvaluated: NotEvaluatedReason | null; writes: LadderWrite[] }> {
  if (!isKnowledgeLadderWriterEnabled(options.env)) throw new KnowledgeLadderRefusal('KNOWLEDGE_LADDER_WRITER_OFF');
  const writes: LadderWrite[] = [];
  for (const behaviourKey of input.behaviourKeys) {
    const result = await writeSubject({ organizationId: input.organizationId, athleteId: input.athleteId, behaviourKey, asOf: input.asOf }, options);
    if ('notEvaluated' in result) return finish(result.notEvaluated, writes);
    writes.push(result);
  }
  return finish(null, writes);
}
