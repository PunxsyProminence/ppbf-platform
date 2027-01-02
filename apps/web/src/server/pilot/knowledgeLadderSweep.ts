// The nightly caller of the SHADOW knowledge ladder writer (SIA-02; PLAN and GO on issue 3013, comments 8095257526 and
// 8095379965). For every gym it saves the standing of each athlete and behaviour at the last review point, through
// writePatternSnapshots, so the ladder grows without a coach asking. scripts/pilot-save-knowledge-ladder.ts runs it;
// .github/workflows/knowledge-ladder-save.yml runs that.
//
// WHAT IT WALKS: each athlete who is not deleted, with each behaviour they have a report of by the review point or a current
// snapshot of. Any other pair could only answer `no_readings`. The writer trusts its caller for the athlete, and answers
// `unchanged` without meeting the database's own check, so a deleted athlete is left out here.
//
// ONE REVIEW POINT FOR THE WHOLE RUN, taken once at the start, so a run that crosses the gym's midnight does not mix two days.
// A missed night is not filled in later: the next run saves the standing as it is then.
//
// ONE WRITER CALL PER ATHLETE AND BEHAVIOUR. One pair's error is counted and the rest go on; a call that names several
// behaviours would lose the others' outcomes when one is busy. A connection lost while the writer works on a pair fails that
// pair; one lost during this module's own reads or the writer's clock read can end the run, and the script says so and fails.
// The pairs run behaviour by behaviour, so the athletes of one gym and behaviour share one read of its reports (SharedGymRead,
// knowledgeLadderWriter.ts).
//
// THE SUMMARY IS COUNTS AND FIXED CODES ONLY. It is printed in a public log and the athletes are minors: no gym, athlete,
// behaviour, account or report id, and no error text.

import { query } from './db';
import { ConflictError } from './errors';
import {
  isKnowledgeLadderWriterEnabled, KnowledgeLadderRefusal, lastClosedReviewPoint, writePatternSnapshots,
  type LadderWriteOutcome, type SharedGymRead,
} from './knowledgeLadderWriter';

// $1 gym, $2 the review point, to the end of its millisecond as the writer reads it. "Current" is the writer's own meaning: a
// pattern snapshot that no supersession names.
const PAIRS = `select p.behaviour_key, p.athlete_id
    from (select o.behaviour_key, o.athlete_id
            from pilot.behaviour_observations o
           where o.organization_id = $1 and o.observed_at < $2::timestamptz + interval '1 millisecond' and o.deidentified_at is null
          union
          select s.behaviour_key, s.athlete_id
            from pilot.knowledge_ladder_snapshots s
           where s.organization_id = $1 and s.policy_kind = 'pattern_formation'
             and not exists (select 1 from pilot.knowledge_ladder_supersessions x
                              where x.organization_id = s.organization_id and x.superseded_snapshot_id = s.snapshot_id)) p
    join pilot.athletes a on a.organization_id = $1 and a.athlete_id = p.athlete_id and a.deleted_at is null
   order by p.behaviour_key, p.athlete_id`;

export interface KnowledgeLadderSweepSummary {
  readonly mode: 'dry_run' | 'applied';
  readonly review_date: string;
  readonly gyms: number;
  /** Gyms with something to evaluate and no pattern bar in force: normal until a gym ratifies one. */
  readonly gyms_without_a_bar: number;
  /** Pairs the engine evaluated and the writer answered for, whatever the answer. */
  readonly evaluations: number;
  readonly outcomes: Readonly<Record<LadderWriteOutcome, number>>;
  /** Pairs, or whole gyms, that ended in an error. Above zero, the run is a failure. */
  readonly failed: number;
  /** The same failures by machine code (failureCode). */
  readonly failures: Readonly<Record<string, number>>;
  readonly elapsed_ms: number;
}

// The only failure names the public log may hold. pilot-save-knowledge-ladder.test.ts fails when a guard or refusal is missing here.
const REFUSALS: ReadonlySet<string> = new Set([
  // The ladder's guards (its migrations) and the writer's and this module's own refusals.
  'KNOWLEDGE_LADDER_EVALUATION_NOT_IDS_AND_CODES', 'KNOWLEDGE_LADDER_IS_NOT_TRUNCATED', 'KNOWLEDGE_LADDER_LESSON_ROWS_HELD',
  'KNOWLEDGE_LADDER_LESSON_ROW_NOT_ITS_ANSWER',
  'KNOWLEDGE_LADDER_LESSON_STANDS_ON_AN_ESTABLISHED_PATTERN', 'KNOWLEDGE_LADDER_LESSON_STANDS_ON_THE_PATTERN_WHEN_IT_BEGAN',
  'KNOWLEDGE_LADDER_LOCK_TIMEOUT_INVALID',
  'KNOWLEDGE_LADDER_NEEDS_READ_COMMITTED', 'KNOWLEDGE_LADDER_NO_REVIEW_POINT', 'KNOWLEDGE_LADDER_ONE_SUBJECT_PER_TRANSACTION',
  'KNOWLEDGE_LADDER_SNAPSHOT_ADMITTED_EVIDENCE', 'KNOWLEDGE_LADDER_SNAPSHOT_ATHLETE_OF_THIS_GYM',
  'KNOWLEDGE_LADDER_SNAPSHOT_BAR_IN_FORCE', 'KNOWLEDGE_LADDER_SNAPSHOT_CUTOFF_IN_THE_FUTURE',
  'KNOWLEDGE_LADDER_SNAPSHOT_IS_NOT_CHANGED', 'KNOWLEDGE_LADDER_SNAPSHOT_IS_NOT_DELETED',
  'KNOWLEDGE_LADDER_SNAPSHOT_OWN_INTERVENTION', 'KNOWLEDGE_LADDER_SUPERSESSION_BY_A_CURRENT_LATER_SNAPSHOT',
  'KNOWLEDGE_LADDER_SUPERSESSION_IS_NOT_CHANGED', 'KNOWLEDGE_LADDER_SUPERSESSION_IS_NOT_DELETED',
  'KNOWLEDGE_LADDER_SUPERSESSION_SAME_SUBJECT', 'KNOWLEDGE_LADDER_SUPERSESSION_SNAPSHOT_NOT_WRITTEN',
  'KNOWLEDGE_LADDER_WRITER_OFF',
  // scripts/lib/postgres-write-target.mjs.
  'INCOMPLETE_POSTGRES_TARGET', 'INVALID_POSTGRES_CONNECTION_STRING', 'INVALID_POSTGRES_PROTOCOL',
  'MISSING_PPBF_EXPECTED_POSTGRES_DATABASE', 'MISSING_PPBF_EXPECTED_POSTGRES_HOSTNAME', 'POSTGRES_TARGET_MISMATCH',
]);
const NETWORK_CODES: ReadonlySet<string> = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'EPIPE', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN',
  'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'ERR_TLS_CERT_ALTNAME_INVALID',
]);
// An SQLSTATE of a class these statements can plausibly meet (the classes are in PostgreSQL's own errcodes.txt; the rest are UNKNOWN).
const SQLSTATE = /^(?:08|0A|21|22|23|25|26|28|2D|3D|3F|40|42|53|54|55|57|58|P0|XX)[0-9A-Z]{3}$/;

/** An error as a machine code from the lists above, a refusal's name before its SQLSTATE (the guards share a few), else UNKNOWN. */
export function failureCode(error: unknown): string {
  const inner = (error as { errors?: unknown[] } | null)?.errors?.[0];
  for (const from of [error, inner] as Array<{ code?: unknown; message?: unknown } | null | undefined>) {
    if (typeof from?.message === 'string' && REFUSALS.has(from.message)) return from.message;
    if (typeof from?.code === 'string' && (NETWORK_CODES.has(from.code) || SQLSTATE.test(from.code))) return from.code;
  }
  return 'UNKNOWN';
}

/** Saves every gym's standings (or, without `apply`, says what it would save). Refuses before any read while the switch is off. */
export async function runKnowledgeLadderSweep(options: {
  readonly apply: boolean;
  readonly now?: Date;
  readonly env?: Record<string, string | undefined>;
  readonly lockTimeoutMs?: number;
}): Promise<KnowledgeLadderSweepSummary> {
  if (!isKnowledgeLadderWriterEnabled(options.env)) throw new KnowledgeLadderRefusal('KNOWLEDGE_LADDER_WRITER_OFF');
  const started = Date.now();
  const point = lastClosedReviewPoint(options.now ?? new Date());
  if (!point) throw new KnowledgeLadderRefusal('KNOWLEDGE_LADDER_NO_REVIEW_POINT');

  const outcomes: Record<LadderWriteOutcome, number> = {
    written: 0, would_write: 0, unchanged: 0, no_readings: 0, later_review_point_stands: 0, busy: 0,
  };
  const failures: Record<string, number> = {};
  const fail = (code: string) => { failures[code] = (failures[code] ?? 0) + 1; };
  let gymsWithoutABar = 0;

  const saveGym = async (organizationId: string) => {
    const shared: SharedGymRead = { read: null };
    const pairs = await query<{ behaviour_key: string; athlete_id: string }>(PAIRS, [organizationId, point.asOf]);
    for (const pair of pairs) {
      try {
        const { notEvaluated, writes } = await writePatternSnapshots(
          { organizationId, athleteId: pair.athlete_id, behaviourKeys: [pair.behaviour_key], asOf: point.asOf },
          { env: options.env, lockTimeoutMs: options.lockTimeoutMs, dryRun: !options.apply, shared },
        );
        if (notEvaluated) {
          // The bars are the gym's, so no other pair of it can be evaluated either. No bar is normal; one that cannot be read is a fault.
          if (notEvaluated === 'no_pattern_bar_in_force') gymsWithoutABar += 1;
          else fail(notEvaluated.toUpperCase());
          return;
        }
        for (const write of writes) outcomes[write.outcome] += 1;
      } catch (error) {
        // Somebody is changing this pair's reports: nothing was saved, and the next night tries again.
        if (error instanceof ConflictError && error.code === 'KNOWLEDGE_LADDER_BUSY') outcomes.busy += 1;
        else fail(failureCode(error));
      }
    }
  };

  const gyms = await query<{ organization_id: string }>('select organization_id from pilot.organizations order by organization_id');
  for (const { organization_id: organizationId } of gyms) {
    try {
      await saveGym(organizationId);
    } catch (error) {
      fail(failureCode(error));
    }
  }
  return {
    mode: options.apply ? 'applied' : 'dry_run',
    review_date: point.reviewDate,
    gyms: gyms.length,
    gyms_without_a_bar: gymsWithoutABar,
    evaluations: Object.values(outcomes).reduce((sum, count) => sum + count, 0),
    outcomes,
    failed: Object.values(failures).reduce((sum, count) => sum + count, 0),
    failures,
    elapsed_ms: Date.now() - started,
  };
}
