// SHADOW knowledge ladder writer (build item 14). Saves one athlete's standing on one behaviour, as the live stored-bar tier
// path computes it (D1: patterns/fromStore.ts -> tiers.ts), as a pattern snapshot in pilot.knowledge_ladder_snapshots, and
// records that it replaces the subject's current snapshot (pilot.knowledge_ladder_supersessions). Item 13 (#2967) made the
// tables; item 16 reads them.
//
// OFF BY DEFAULT: nothing is written unless PPBF_SHADOW_KNOWLEDGE_LADDER_WRITER is exactly 'true'. STAFF ONLY AND THIS GYM'S
// ONLY: its one caller is POST /api/pilot/coach/knowledge-ladder, which checks the role and the athlete and passes the
// session's organization; this module trusts that caller for both.
//
// THE REVIEW POINT (OD-2026-11-21-004 LL-Q2 A): the end of the last gym day that has ended, as GET behaviour-patterns reads it.
//
// EVERY SUBJECT IN A TRANSACTION OF ITS OWN (#2967, Concurrency and release gate 4). Per behaviour:
//   1. The evidence read, outside any ladder transaction: the gym's bars in force and its reports of this behaviour, through
//      the same read and engine as GET behaviour-patterns.
//   2. BEGIN ISOLATION LEVEL READ COMMITTED (named, so a different database default cannot change it); a lock timeout; the
//      subject lock first (pilot.knowledge_ladder_lock, the guards' own); the subject's current pattern snapshots; the
//      snapshot; one supersession per current snapshot; COMMIT. Nothing else: no report, athlete, bar, execution or review
//      row is written, and no other subject is touched. The writer opens its own connection and takes none from a caller,
//      so a report write can never share its transaction.
//   3. On 40P01 (a deadlock, e.g. with the retention purge's name scrub) or 55P03 (the lock timeout), the whole of 1 and 2
//      again, up to LADDER_ATTEMPTS times; also when the guard finds an admitted report revised since the read. Then a 409,
//      and nothing is written.
//
// LESSON ROWS ARE REFUSED HERE (D2, D5; OD-2026-12-20-001). Until item 15 ratifies the v2 lesson bar, this writer saves no
// athlete_lesson row at all, not even the unlabelled, abstaining one the database's lesson hold would take.
//
// `evaluation` HOLDS IDS, REASON CODES AND YES/NO FLAGS ONLY (#2967 release gate 1): the per-tier shortfall codes, the withheld
// codes, the single-observer flag and the observation ids the engine listed for a person to look at. Never a number, a name, an
// account id (an account id can be an email), a note, a lesson label or a component "effect". Checked before every insert.

import type { PoolClient } from 'pg';

import { addGymDays, gymDayIso, parseInstantAsGymTime } from '../../lib/gymTime';
import { listBehaviourReadingsForEvaluation } from './behaviourObservations';
import { withPoolClient } from './db';
import { ConflictError } from './errors';
import { listActiveLearningPolicies, PATTERN_TIERS, type PatternTier } from './learningPolicies';
import { admitObservations } from './patterns/evidence';
import { evaluateStoredPatternStanding, observationFromStored, standingBars, type NotEvaluatedReason } from './patterns/fromStore';
import type { PatternTierEvaluation, TierShortfall } from './patterns/tiers';
import type { PatternReasonCode } from './patterns/types';

export const KNOWLEDGE_LADDER_WRITER_ENV = 'PPBF_SHADOW_KNOWLEDGE_LADDER_WRITER';
/** Tries per subject; each try waits at most the lock timeout for any one lock. appNotes.ts and drillLibraryWithdraw.ts precedents. */
export const LADDER_ATTEMPTS = 3;
const LADDER_LOCK_TIMEOUT_MS = 2_000;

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
const listOf = (value: unknown, ok: (item: unknown) => boolean) => Array.isArray(value) && value.every(ok);

/** The payload restriction: exactly the shape above, every string a known code or an observation id. Else refused. */
export function assertLadderEvaluation(value: unknown): asserts value is LadderEvaluation {
  const ok = exactly(value, EVALUATION_KEYS)
    && exactly(value.standings, PATTERN_TIERS)
    && PATTERN_TIERS.every((tier) => {
      const standing = (value.standings as Record<string, unknown>)[tier];
      return exactly(standing, ['met', 'shortfalls']) && typeof standing.met === 'boolean'
        && listOf(standing.shortfalls, (code) => typeof code === 'string' && own(SHORTFALL_CODES, code));
    })
    && listOf(value.withheld, (code) => typeof code === 'string' && WITHHELD_CODES.has(code))
    && typeof value.singleObserver === 'boolean'
    && ID_LISTS.every((key) => listOf(value[key], (id) => typeof id === 'string' && UUID.test(id)));
  if (!ok) throw new KnowledgeLadderRefusal('KNOWLEDGE_LADDER_EVALUATION_NOT_IDS_AND_CODES');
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
  /** A lesson's columns: always refused until item 15 (see insertLadderSnapshot). */
  readonly lesson: null | {
    readonly interventionId: string;
    readonly outcomeId: string | null;
    readonly patternSnapshotId: string | null;
    readonly label: string | null;
    readonly verdicts: null | { readonly rulingC: string; readonly mannWhitneyNap: string; readonly dualCriterion: string };
  };
  readonly evaluation: unknown;
}

const INSERT_SNAPSHOT = `insert into pilot.knowledge_ladder_snapshots (organization_id, athlete_id, behaviour_key, policy_kind, policy_id,
    policy_version, calibration_policy_id, calibration_policy_version, evidence_cutoff, algorithm_version, admitted_observation_ids, tier,
    intervention_id, outcome_id, pattern_snapshot_id, lesson_label, ruling_c_verdict, mann_whitney_nap_verdict, dual_criterion_verdict,
    evaluation)
  values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::uuid[], $12, $13, $14, $15, $16, $17, $18, $19, $20::jsonb)
  returning snapshot_id`;

/**
 * Inserts one snapshot on a client already inside the ladder transaction, and returns the id the database gave it. Refused
 * before any SQL: every lesson row (the lesson hold, D2 and D5: no v2 lesson bar is ratified, so verdict test C abstains and
 * nothing about a lesson is saved, including the component verdicts the database's hold does not check on their own), and an
 * evaluation that is not ids and codes only.
 */
export async function insertLadderSnapshot(client: Pick<PoolClient, 'query'>, row: LadderSnapshotRow): Promise<string> {
  if (row.policyKind !== 'pattern_formation' || row.lesson !== null) {
    throw new KnowledgeLadderRefusal('KNOWLEDGE_LADDER_LESSON_ROWS_HELD');
  }
  assertLadderEvaluation(row.evaluation);
  // Every column is bound, lesson ones included, so the refusal above is this writer's own: without it the database's hold
  // would take an unlabelled lesson row whose ruling C verdict abstains (#2967, the lesson hold). Item 15 replaces it.
  const lesson = row.lesson as LadderSnapshotRow['lesson'];
  const result = await client.query<{ snapshot_id: string }>(INSERT_SNAPSHOT, [
    row.organizationId, row.athleteId, row.behaviourKey, row.policyKind, row.policyId, row.policyVersion, row.calibrationPolicyId,
    row.calibrationPolicyVersion, row.evidenceCutoff, row.algorithmVersion, [...row.admittedObservationIds], row.tier,
    lesson?.interventionId ?? null, lesson?.outcomeId ?? null, lesson?.patternSnapshotId ?? null, lesson?.label ?? null,
    lesson?.verdicts?.rulingC ?? null, lesson?.verdicts?.mannWhitneyNap ?? null, lesson?.verdicts?.dualCriterion ?? null,
    JSON.stringify(row.evaluation),
  ]);
  return result.rows[0].snapshot_id;
}

// The subject's current pattern snapshots (none names them replaced), read under the subject lock, and whether one was taken
// at a later review point than this write's.
const CURRENT_SNAPSHOTS = `select s.snapshot_id, s.evidence_cutoff > $4::timestamptz as later
    from pilot.knowledge_ladder_snapshots s
   where s.organization_id = $1 and s.athlete_id = $2 and s.behaviour_key = $3 and s.policy_kind = 'pattern_formation'
     and not exists (select 1 from pilot.knowledge_ladder_supersessions x
                      where x.organization_id = s.organization_id and x.superseded_snapshot_id = s.snapshot_id)
   order by s.ladder_sequence`;
const SUPERSEDE = `insert into pilot.knowledge_ladder_supersessions (organization_id, superseded_snapshot_id, superseding_snapshot_id)
  values ($1, $2, $3)`;

export type LadderWriteOutcome = 'written' | 'no_readings' | 'later_review_point_stands';
export interface LadderWrite {
  readonly behaviourKey: string;
  readonly outcome: LadderWriteOutcome;
  /** How many current snapshots this one replaced. */
  readonly superseded: number;
}

export interface LadderWriterOptions {
  readonly env?: Record<string, string | undefined>;
  readonly lockTimeoutMs?: number;
  /** For tests: after the evidence read, before the ladder transaction begins. */
  readonly beforeTransaction?: (attempt: number) => Promise<void> | void;
  /** For tests: after a try that will be tried again, with the reason. */
  readonly onRetry?: (attempt: number, reason: string) => Promise<void> | void;
}

interface Subject { readonly organizationId: string; readonly athleteId: string; readonly behaviourKey: string; readonly asOf: string }

const EVIDENCE_CHANGED = 'pilot_knowledge_ladder_snapshots_admitted_evidence';
function retryReason(error: unknown): string | null {
  const { code, constraint } = (error ?? {}) as { code?: unknown; constraint?: unknown };
  if (code === '40P01' || code === '55P03') return code;
  return code === '23514' && constraint === EVIDENCE_CHANGED ? EVIDENCE_CHANGED : null;
}

/**
 * The tier engine's version, saved as every snapshot's algorithm_version. Bump it with any change to the engine:
 * knowledgeLadderWriter.test.ts pins a hash of patterns/fromStore.ts and every file under patterns/ it imports, and fails
 * until this and the hash are updated together. (Not the release commit: the release stamp the deploy sets is never read by
 * the app; see DEPLOYMENT_ONLY in environmentInventory.workflow.test.ts.)
 */
export const PATTERN_ENGINE_VERSION = 'tiers@1';

async function attemptSubject(subject: Subject, attempt: number, options: LadderWriterOptions): Promise<LadderWrite | { notEvaluated: NotEvaluatedReason }> {
  const activePolicies = await listActiveLearningPolicies(subject.organizationId);
  const gymReadings = standingBars(activePolicies).notEvaluated === null
    ? await listBehaviourReadingsForEvaluation(subject.organizationId, subject.behaviourKey)
    : [];
  const standing = evaluateStoredPatternStanding({ ...subject, activePolicies, gymReadings });
  if (!standing.evaluation || !standing.bars.pattern) return { notEvaluated: standing.notEvaluated ?? 'no_pattern_bar_in_force' };
  // The reports the engine admitted (tiers.ts admits these: this athlete's, of this behaviour, at asOf; fromStore.ts).
  const admitted = admitObservations(
    { organizationId: subject.organizationId, athleteId: subject.athleteId, behaviourKey: subject.behaviourKey },
    gymReadings.filter((row) => row.behaviour_key === subject.behaviourKey && row.athlete_id === subject.athleteId).map(observationFromStored),
    subject.asOf,
  ).admitted.map((reading) => reading.observationId);
  // asOf is a millisecond; a stored report time can carry microseconds the engine's read drops. The cutoff runs to the end of
  // asOf's millisecond, so every report the engine admitted is at or before it, as the guard checks.
  const cutoff = new Date(subject.asOf).toISOString().replace(/Z$/, '999Z');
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
    algorithmVersion: PATTERN_ENGINE_VERSION,
    admittedObservationIds: admitted,
    tier: standing.evaluation.tier,
    lesson: null,
    evaluation: ladderEvaluation(standing.evaluation),
  };
  const lockTimeoutMs = options.lockTimeoutMs ?? LADDER_LOCK_TIMEOUT_MS;
  if (!Number.isInteger(lockTimeoutMs) || lockTimeoutMs < 1) throw new KnowledgeLadderRefusal('KNOWLEDGE_LADDER_LOCK_TIMEOUT_INVALID');
  await options.beforeTransaction?.(attempt);

  return withPoolClient(async (client) => {
    await client.query('begin isolation level read committed');
    try {
      await client.query(`set local lock_timeout = '${lockTimeoutMs}ms'`);
      await client.query('select pilot.knowledge_ladder_lock($1, $2, $3)', [subject.organizationId, subject.athleteId, subject.behaviourKey]);
      const current = (await client.query<{ snapshot_id: string; later: boolean }>(
        CURRENT_SNAPSHOTS, [subject.organizationId, subject.athleteId, subject.behaviourKey, cutoff],
      )).rows;
      let write: LadderWrite;
      if (current.some((snapshot) => snapshot.later)) {
        write = { behaviourKey: subject.behaviourKey, outcome: 'later_review_point_stands', superseded: 0 };
      } else if (admitted.length === 0 && current.length === 0) {
        write = { behaviourKey: subject.behaviourKey, outcome: 'no_readings', superseded: 0 };
      } else {
        const snapshotId = await insertLadderSnapshot(client, row);
        for (const earlier of current) await client.query(SUPERSEDE, [subject.organizationId, earlier.snapshot_id, snapshotId]);
        write = { behaviourKey: subject.behaviourKey, outcome: 'written', superseded: current.length };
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
      if (attempt >= LADDER_ATTEMPTS) {
        throw new ConflictError("This athlete's reports are being changed right now. Nothing was saved; try again in a moment.", 'KNOWLEDGE_LADDER_BUSY');
      }
      await options.onRetry?.(attempt, reason);
    }
  }
}

/**
 * Saves the standing of one athlete on each behaviour named, at asOf, one behaviour after another, each in its own
 * transaction. With no pattern bar in force (or an unreadable bar) nothing is evaluated or written, and the reason is returned.
 */
export async function writePatternSnapshots(
  input: { organizationId: string; athleteId: string; behaviourKeys: readonly string[]; asOf: string },
  options: LadderWriterOptions = {},
): Promise<{ notEvaluated: NotEvaluatedReason | null; writes: LadderWrite[] }> {
  if (!isKnowledgeLadderWriterEnabled(options.env)) throw new KnowledgeLadderRefusal('KNOWLEDGE_LADDER_WRITER_OFF');
  const writes: LadderWrite[] = [];
  for (const behaviourKey of input.behaviourKeys) {
    const result = await writeSubject({ organizationId: input.organizationId, athleteId: input.athleteId, behaviourKey, asOf: input.asOf }, options);
    if ('notEvaluated' in result) return { notEvaluated: result.notEvaluated, writes };
    writes.push(result);
  }
  return { notEvaluated: null, writes };
}
