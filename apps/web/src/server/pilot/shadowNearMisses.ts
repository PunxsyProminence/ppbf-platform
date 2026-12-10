import type { PoolClient } from 'pg';

import { query, withTransaction } from './db';
import { NotFoundError } from './errors';
import { fileEscalation, shouldAutoEscalateNearMiss } from './escalationLadder';
import { writeShadowAuditEntry } from './shadowAuditEntries';

export type ShadowNearMissSeverity = 'low' | 'moderate' | 'high' | 'critical';

export interface ShadowNearMissRow {
  near_miss_id: string;
  organization_id: string;
  athlete_id: string;
  decision_id: string | null;
  description: string;
  severity: ShadowNearMissSeverity;
  detected_by: 'system' | 'human';
  detected_by_account_id: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

/**
 * Records a near miss for coach/admin review.
 *
 * `detectedBy` defaults to 'human', which is how every caller before the
 * contact-clearance gate used this: a person noticing something and flagging it.
 * The gate passes 'system' -- it is a deterministic rule (contact logged for an
 * athlete with no current medical clearance), not a heuristic, so it does not
 * carry the "what threshold, what window" product question that kept
 * system-detected flagging out of this module originally.
 *
 * `detected_by_account_id` is still the submitting account even for a system
 * detection: knowing who filed the observation that tripped the rule is the
 * useful provenance, and the column is nullable rather than required.
 */
export interface FlagNearMissInput {
  organizationId: string;
  athleteId: string;
  decisionId?: string | null;
  description: string;
  severity: ShadowNearMissSeverity;
  detectedByAccountId: string;
  detectedByRole: string;
  detectedBy?: 'system' | 'human';
  metadata?: Record<string, unknown>;
  /**
   * Runs inside the insert's transaction, after the row and its audit entry
   * and before any escalation, so whatever it writes commits with the near
   * miss or not at all. painReportAlert.ts uses it for the athlete's note on
   * a pain report, which this module deliberately never names (no reader of
   * near misses here may carry it; painReportReviewReaders.test.ts).
   */
  withinTransaction?: (client: PoolClient, row: ShadowNearMissRow) => Promise<void>;
  /**
   * Once per alert however often its sender retries (OBS-1, 19A-F1). Inside
   * the transaction: a lock on (organization, key), so two sends at once are
   * taken one after the other; then this athlete's near miss with the key.
   * When there is one, no second row, audit entry or escalation is written
   * and `withinTransaction` does not run; `onFound` does, and the stored near
   * miss is returned marked `reused: true`. Otherwise the insert runs as
   * without it, with the key added to the metadata as `dedupe_key`.
   */
  dedupe?: NearMissDedupe;
}

export async function flagNearMiss(input: FlagNearMissInput): Promise<ShadowNearMissRow & { readonly reused?: true }> {
  const { dedupe, ...nearMiss } = input;
  return withTransaction(async (client) => {
    if (!dedupe) return insertNearMiss(client, nearMiss);
    await client.query(
      `select pg_advisory_xact_lock(hashtextextended('pilot.shadow_near_misses|' || $1 || '|' || $2, 0))`,
      [nearMiss.organizationId, dedupe.key],
    );
    const stored = await client.query<ShadowNearMissRow>(
      `select near_miss_id, organization_id, athlete_id, decision_id, description, severity, detected_by, detected_by_account_id, metadata, created_at
       from pilot.shadow_near_misses
       where organization_id = $1
         and athlete_id = $2
         and metadata->>'dedupe_key' = $3
       order by created_at asc`,
      [nearMiss.organizationId, nearMiss.athleteId, dedupe.key],
    );
    for (const row of stored.rows) {
      if (!dedupe.sameAs || await dedupe.sameAs(client, row)) {
        await dedupe.onFound?.(client, row);
        return { ...row, reused: true as const };
      }
    }
    return insertNearMiss(client, {
      ...nearMiss,
      metadata: { ...(nearMiss.metadata ?? {}), dedupe_key: dedupe.key },
    });
  });
}

/**
 * How flagNearMiss's `dedupe` tells a resend of one alert from a new one. `key` is
 * the caller's identity for the alert (a digest; it is stored in the near
 * miss's metadata as `dedupe_key`). `sameAs`, when given, is asked about each
 * stored near miss carrying the key, inside the lock, and a near miss it
 * refuses does not count as this one: the caller's way to compare what it may
 * not put in the key.
 */
export interface NearMissDedupe {
  readonly key: string;
  readonly sameAs?: (client: PoolClient, row: ShadowNearMissRow) => Promise<boolean>;
  /**
   * Runs inside the lock when a stored near miss is this one, before it is
   * returned: the caller's chance to complete, once, what an earlier send
   * left out. painReportAlert.ts writes the shadow event there if it is
   * missing.
   */
  readonly onFound?: (client: PoolClient, row: ShadowNearMissRow) => Promise<void>;
}

async function insertNearMiss(client: PoolClient, input: FlagNearMissInput): Promise<ShadowNearMissRow> {
  // A cited decision must be about the same athlete, in the same gym. The
  // column's foreign key is on decision_id alone, and the route clears only
  // the athlete in the body, so nothing else stopped a near miss about one
  // child from pointing at another child's decision (CL-A16). Missing,
  // another athlete's and another gym's all answer the same 404. Compared
  // as lowercase text so a malformed id is a 404 rather than a cast error,
  // and an uppercase UUID still matches.
  if (input.decisionId) {
    const decision = await client.query(
      `select 1 from pilot.shadow_decisions
       where organization_id = $1 and decision_id::text = lower($2) and athlete_id = $3`,
      [input.organizationId, input.decisionId, input.athleteId],
    );
    if (decision.rows.length === 0) {
      throw new NotFoundError('Decision not found for this athlete.', 'SHADOW_NEAR_MISS_DECISION_NOT_FOUND');
    }
  }

  const result = await client.query<ShadowNearMissRow>(
    `insert into pilot.shadow_near_misses
     (organization_id, athlete_id, decision_id, description, severity, detected_by, detected_by_account_id, metadata)
     values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)
     returning near_miss_id, organization_id, athlete_id, decision_id, description, severity, detected_by, detected_by_account_id, metadata, created_at`,
    [
      input.organizationId,
      input.athleteId,
      input.decisionId ?? null,
      input.description,
      input.severity,
      input.detectedBy ?? 'human',
      input.detectedByAccountId,
      JSON.stringify(input.metadata ?? {}),
    ],
  );

  const row = result.rows[0];
  if (!row) {
    throw new Error('Unable to record SHADOW near miss.');
  }

  await writeShadowAuditEntry(client, {
    organizationId: input.organizationId,
    entityType: 'near_miss',
    entityId: row.near_miss_id,
    action: 'flagged',
    actorAccountId: input.detectedByAccountId,
    actorRole: input.detectedByRole,
    afterState: { severity: row.severity, decisionId: row.decision_id },
  });

  if (input.withinTransaction) {
    await input.withinTransaction(client, row);
  }

  // High/critical near misses escalate automatically -- see
  // escalationLadder.ts's module doc for why this is the one chokepoint
  // both contactClearanceGate.ts and painReportAlert.ts flow through, and
  // why 'low'/'moderate' stay pull-only rather than escalating every near
  // miss into noise. Same transaction as the near-miss insert above: one
  // severe enough to escalate must never commit without its escalation.
  if (shouldAutoEscalateNearMiss(row.severity)) {
    await fileEscalation(
      {
        organizationId: input.organizationId,
        sourceType: 'near_miss',
        sourceId: row.near_miss_id,
        athleteId: row.athlete_id,
        severity: row.severity,
        reason: row.description,
        triggeredBy: 'system',
        triggeredByAccountId: input.detectedByAccountId,
        triggeredByRole: input.detectedByRole,
        metadata: { near_miss_id: row.near_miss_id, trigger: (row.metadata as { trigger?: string } | null)?.trigger },
      },
      client,
    );
  }

  return row;
}

/**
 * The most recent near miss already filed for one (athlete, trigger, context)
 * triple. The contact-clearance gate uses this to collapse the several
 * contact observations one session submits (contact_level, contact_rounds,
 * punch_absorbed each arrive as their own POST) into ONE near miss and one
 * escalation, instead of three that say the same thing about the same
 * session -- which buried the escalation surface it was supposed to feed.
 */
export async function findNearMissByTriggerContext(
  organizationId: string,
  athleteId: string,
  trigger: string,
  contextId: string,
): Promise<ShadowNearMissRow | null> {
  const rows = await query<ShadowNearMissRow>(
    `select near_miss_id, organization_id, athlete_id, decision_id, description, severity, detected_by, detected_by_account_id, metadata, created_at
     from pilot.shadow_near_misses
     where organization_id = $1
       and athlete_id = $2
       and metadata->>'trigger' = $3
       and metadata->>'context_id' = $4
     order by created_at desc
     limit 1`,
    [organizationId, athleteId, trigger, contextId],
  );
  return rows[0] ?? null;
}

export async function listNearMisses(organizationId: string, athleteId: string): Promise<ShadowNearMissRow[]> {
  return query<ShadowNearMissRow>(
    `select near_miss_id, organization_id, athlete_id, decision_id, description, severity, detected_by, detected_by_account_id, metadata, created_at
     from pilot.shadow_near_misses
     where organization_id = $1 and athlete_id = $2
     order by created_at desc`,
    [organizationId, athleteId],
  );
}

/**
 * The generation path's read: recent near misses for the athlete a chat turn
 * is about, severity-first so a critical event cannot be pushed out of a
 * capped list by newer low-severity ones. Bounded window and count because
 * this feeds a model prompt, not a report -- the full history stays on the
 * near-misses API.
 */
export async function listRecentNearMisses(
  organizationId: string,
  athleteId: string,
  options: { windowDays?: number; limit?: number } = {},
): Promise<ShadowNearMissRow[]> {
  const windowDays = Math.min(365, Math.max(1, Math.trunc(options.windowDays ?? 90)));
  const limit = Math.min(10, Math.max(1, Math.trunc(options.limit ?? 5)));
  return query<ShadowNearMissRow>(
    `select near_miss_id, organization_id, athlete_id, decision_id, description, severity, detected_by, detected_by_account_id, metadata, created_at
     from pilot.shadow_near_misses
     where organization_id = $1
       and athlete_id = $2
       and created_at > now() - ($3 * interval '1 day')
     order by
       case severity
         when 'critical' then 0
         when 'high' then 1
         when 'moderate' then 2
         else 3
       end asc,
       created_at desc
     limit $4`,
    [organizationId, athleteId, windowDays, limit],
  );
}
