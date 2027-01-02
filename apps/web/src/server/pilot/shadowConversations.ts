import { createHash, randomUUID } from 'node:crypto';

import type { PoolClient } from 'pg';

import { assertActorCanAccessAthlete, isOrganizationAdminRole, type ActorIdentity } from './access';
import { writePilotAuditEvent } from './audit';
import type { PilotRole } from './contracts';
import { query, readOnClient, withTransaction } from './db';
import { SERVABLE_GYM_WIDE_LIBRARY_DOCUMENT_SQL, SERVABLE_LIBRARY_SOURCE_SQL } from './libraryServability';
import { PASSAGE_DISPLAY_RIGHTS, replayCitedPassage } from './shadowEvidence';
import { describeFactSupport, type FactSupport } from './shadowPersonalizationGate';
import {
  normalizePopulationApplicability,
  normalizeStudyPopulation,
  type PopulationApplicability,
  type StudyPopulation,
} from './shadowStudyPopulation';
import {
  alsoCitedTiers,
  gradeableEvidence,
  gradeCitedEvidence,
  higherTier,
  selectStrongestEvidence,
  type ShadowEvidenceTier,
} from './shadowEvidenceTier';

// This query's `s` is the chat session, so the source predicate is written
// against `ls`, the cited source, here.
const SERVABLE_CITED_SOURCE_SQL = SERVABLE_LIBRARY_SOURCE_SQL.replace(/\bs\./g, 'ls.');
import { isMinor } from './wallDisplay';
import { clearMemberConversations } from './shadowConversationDeidentify';
import { bareTypedStaffName } from '@/src/shared/coachDisplayName';
import { accountNotDeletedSql } from './deletedAthletes';
import { storedStaffNameSql } from './staffDisplayNameRead';

export type ShadowConversationSessionType =
  | 'quick_round'
  | 'heavy_bag'
  | 'film_study'
  | 'scout_report'
  | 'board_summary'
  | 'recovery_round';

export type ShadowStoredResponseState = 'ok' | 'filtered';

// Mirrors the client's ShadowEvidenceTier. Stored per assistant message so a
// restored conversation shows the grade the answer was actually given rather
// than falling back to a flattering default -- see the migration note on
// pilot.shadow_chat_messages.
export type ShadowStoredEvidenceTier =
  | 'PROVEN'
  | 'EMERGING'
  | 'EXPERIMENTAL'
  | 'RESEARCH_NEEDED';
export type ShadowReviewStatus = 'open' | 'in_review' | 'resolved' | 'dismissed';
/**
 * Which staff list a review row is on (OD-2026-12-20-002, Overflow B). 'review' is the normal
 * list (review_allowance 'within'); 'overflow' holds rows that came in after the account's hourly
 * human-review allowance was used up. Those take no allowance slot and notify nobody.
 */
export type ShadowReviewList = 'review' | 'overflow';
/** One page of a review list. The gym office's count reads the first page (GymOfficeQueues.tsx). */
export const SHADOW_REVIEW_PAGE_SIZE = 200;
export type ShadowEvidenceClaimStatus = 'supported' | 'research_needed' | 'unavailable' | 'filtered';

export interface ShadowConversation {
  conversationId: string;
  title: string;
  athleteId: string | null;
  sessionType: ShadowConversationSessionType;
  createdAt: string;
  updatedAt: string;
}

export interface ShadowConversationMessage {
  messageId: string;
  role: 'user' | 'assistant';
  content: string;
  responseState: ShadowStoredResponseState | null;
  evidenceTier: ShadowStoredEvidenceTier | null;
  /** The other cited sources' grades, below the headline ("Also cites"); graded again on load. */
  evidenceAlsoCites?: ShadowEvidenceTier[];
  /** Whether a cited source grades the answer, so the badge may name one ("Strongest source"). */
  evidenceSourceGraded?: boolean;
  handoff: string | null;
  createdAt: string;
  /** The tier this row was written under (its own `session_type`), so a
   * reopened conversation labels each answer with its own, not the
   * conversation's latest (21G-F2). */
  sessionType?: ShadowConversationSessionType | null;
  citations?: Array<{
    evidenceId: string;
    token: string;
    sourceTitle: string;
    documentName: string;
    /** The cited passage, only within the rights rule (PASSAGE_DISPLAY_RIGHTS). */
    excerpt?: string;
    studyPopulation: StudyPopulation;
    populationApplicability: PopulationApplicability;
  }>;
}

/**
 * Normalises the validator's reason codes for storage.
 *
 * The invariant is enforced here rather than trusted from callers: the column
 * is only meaningful for a withheld answer, and there are two write paths (the
 * synchronous chat route and the background job processor) that must agree
 * byte-for-byte or the same withheld answer is recorded two ways depending on
 * which tier produced it.
 *
 * An 'ok' response stores null even when the validator returned reasons --
 * `human_review` fires without withholding anything, and it already has a
 * durable artifact in pilot.shadow_human_review_queue. Recording it here too
 * would inflate every rule's share of the withheld population with answers that
 * were never withheld.
 *
 * Empty stays null rather than becoming `{}`: "no reasons recorded" and "zero
 * reasons" would both be true of an empty array, and the check script has to
 * tell a pre-migration row from an attribution bug.
 */
export function storedFilterReasons(
  responseState: ShadowStoredResponseState,
  reasons: string[] | undefined,
): string[] | null {
  if (responseState !== 'filtered') return null;
  const deduped = [...new Set((reasons ?? []).map((reason) => reason.trim()).filter(Boolean))];
  return deduped.length > 0 ? deduped.slice(0, 20) : null;
}

function boundedLimit(value: number | undefined, defaultValue: number, maximum: number): number {
  if (value === undefined) return defaultValue;
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error('Invalid SHADOW result limit');
  }
  return Math.min(value, maximum);
}

function requireTenantOwner(actor: ActorIdentity): void {
  if (!actor.organizationId.trim() || !actor.accountId.trim()) {
    throw new Error('Forbidden: SHADOW data requires an organization-scoped account');
  }
}

interface OwnedConversationRow {
  conversation_id: string;
  athlete_id: string | null;
  session_type: ShadowConversationSessionType;
}

async function loadOwnedConversation(
  actor: ActorIdentity,
  conversationId: string,
): Promise<OwnedConversationRow | null> {
  requireTenantOwner(actor);
  const rows = await query<OwnedConversationRow>(
    `select conversation_id, athlete_id, session_type
     from pilot.shadow_chat_sessions
     where conversation_id = $1
       and organization_id = $2
       and account_id = $3
       and deleted_at is null`,
    [conversationId, actor.organizationId, actor.accountId],
  );
  return rows[0] ?? null;
}

async function assertConversationSubjectAccess(
  actor: ActorIdentity,
  conversation: OwnedConversationRow,
  requestedAthleteId?: string,
  requireExactSubject = false,
): Promise<void> {
  const storedAthleteId = conversation.athlete_id ?? undefined;
  if (requireExactSubject && storedAthleteId !== requestedAthleteId) {
    throw new Error('SHADOW_CONVERSATION_NOT_FOUND');
  }
  if (storedAthleteId) {
    await assertActorCanAccessAthlete(actor, storedAthleteId);
  }
}

export async function assertConversationAccess(input: {
  actor: ActorIdentity;
  conversationId: string;
  athleteId?: string;
  requireExactSubject?: boolean;
}): Promise<void> {
  const conversation = await loadOwnedConversation(input.actor, input.conversationId);
  if (!conversation) throw new Error('SHADOW_CONVERSATION_NOT_FOUND');
  try {
    await assertConversationSubjectAccess(
      input.actor,
      conversation,
      input.athleteId,
      input.requireExactSubject ?? false,
    );
  } catch {
    throw new Error('SHADOW_CONVERSATION_NOT_FOUND');
  }
}

export async function resolveConversation(input: {
  actor: ActorIdentity;
  conversationId?: string;
  athleteId?: string;
  sessionType: ShadowConversationSessionType;
  firstMessage: string;
}): Promise<string> {
  requireTenantOwner(input.actor);

  if (input.conversationId) {
    const existing = await loadOwnedConversation(input.actor, input.conversationId);
    if (!existing) throw new Error('SHADOW_CONVERSATION_NOT_FOUND');
    try {
      await assertConversationSubjectAccess(input.actor, existing, input.athleteId, true);
    } catch {
      throw new Error('SHADOW_CONVERSATION_NOT_FOUND');
    }
    return existing.conversation_id;
  }

  if (input.athleteId) {
    await assertActorCanAccessAthlete(input.actor, input.athleteId);
  }

  const conversationId = randomUUID();
  const title = input.firstMessage.replace(/\s+/g, ' ').trim().slice(0, 80) || 'New conversation';
  await query(
    `insert into pilot.shadow_chat_sessions
       (conversation_id, organization_id, account_id, athlete_id, title, session_type)
     values ($1, $2, $3, $4, $5, $6)`,
    [
      conversationId,
      input.actor.organizationId,
      input.actor.accountId,
      input.athleteId ?? null,
      title,
      input.sessionType,
    ],
  );
  return conversationId;
}

export async function appendConversationExchange(input: {
  actor: ActorIdentity;
  conversationId: string;
  userMessage: string;
  assistantMessage: string;
  sessionType: ShadowConversationSessionType;
  topic: string;
  responseState: ShadowStoredResponseState;
  // Both are stored so a restored conversation replays what the user actually
  // saw. Omitting evidenceTier is not the same as grading a message well: the
  // read path maps null to RESEARCH_NEEDED.
  evidenceTier?: ShadowStoredEvidenceTier;
  handoff?: string;
  filterReasons?: string[];
  evidence?: {
    bundleId: string;
    availability: 'available' | 'unavailable';
    citationIds: string[];
  };
}, onClient?: PoolClient): Promise<string> {
  requireTenantOwner(input.actor);

  const write = async (client: PoolClient) => {
    const owned = await client.query<{ conversation_id: string }>(
      `select conversation_id
       from pilot.shadow_chat_sessions
       where conversation_id = $1
         and organization_id = $2
         and account_id = $3
         and deleted_at is null
       for update`,
      [input.conversationId, input.actor.organizationId, input.actor.accountId],
    );
    if (!owned.rows[0]) {
      throw new Error('SHADOW_CONVERSATION_NOT_FOUND');
    }

    const userMessageId = randomUUID();
    const assistantMessageId = randomUUID();
    await client.query(
      `insert into pilot.shadow_chat_messages
         (message_id, conversation_id, organization_id, account_id, role, content, response_state, topic, session_type, evidence_tier, handoff, filter_reasons, created_at)
       values
         ($1, $2, $3, $4, 'user', $5, null, $9, $10, null, null, null, statement_timestamp()),
         ($6, $2, $3, $4, 'assistant', $7, $8, $9, $10, $11, $12, $13, statement_timestamp() + interval '1 microsecond')`,
      [
        userMessageId,
        input.conversationId,
        input.actor.organizationId,
        input.actor.accountId,
        input.userMessage.slice(0, 12_000),
        assistantMessageId,
        input.assistantMessage.slice(0, 12_000),
        input.responseState,
        input.topic.replace(/\s+/g, ' ').trim().slice(0, 100) || 'general',
        input.sessionType,
        input.evidenceTier ?? null,
        input.handoff?.slice(0, 500) ?? null,
        storedFilterReasons(input.responseState, input.filterReasons),
      ],
    );
    await client.query(
      `update pilot.shadow_chat_sessions
       set session_type = $1, updated_at = now()
       where conversation_id = $2
         and organization_id = $3
         and account_id = $4`,
      [input.sessionType, input.conversationId, input.actor.organizationId, input.actor.accountId],
    );

    if (input.evidence) {
      await writeAssistantEvidenceRecords(client, {
        actor: input.actor,
        conversationId: input.conversationId,
        assistantMessageId,
        responseState: input.responseState,
        evidence: input.evidence,
      });
    }
    return assistantMessageId;
  };
  // In the caller's transaction when it has one (storeExchangeInTime), else in its own.
  return onClient ? write(onClient) : withTransaction(write);
}

const STORE_LIMIT_MS = 2_000;

/**
 * Stores a message and a fixed answer that must go out whatever the database
 * does: the emergency line for a message that is also a disclosure (the chat
 * route). A new chat and its two messages are one transaction. Never throws:
 * after null the review row names no message.
 *
 * The caller waits two seconds, the wait for a free connection included. What
 * comes through later undoes itself, as no review row names it: before the
 * COMMIT by rolling back, and when the COMMIT was already under way by taking it
 * out again. That is tried once: should it fail too, the log says so and the
 * message stands in its sender's own chats.
 */
export async function storeExchangeInTime(
  input: Omit<Parameters<typeof appendConversationExchange>[0], 'conversationId' | 'evidence'>
    & { conversationId?: string; athleteId?: string },
): Promise<{ conversationId: string; assistantMessageId: string } | null> {
  let late = false;
  let written: { conversationId: string; assistantMessageId: string } | undefined;
  const storing = withTransaction(async (client) => {
    // So that one that waits for a lock gives its connection back.
    await client.query(`set local statement_timeout = ${STORE_LIMIT_MS}`);
    const conversationId = await readOnClient(client, () => resolveConversation({ ...input, firstMessage: input.userMessage }));
    const assistantMessageId = await appendConversationExchange({ ...input, conversationId }, client);
    if (late) throw new Error('SHADOW_EXCHANGE_LATE');
    written = { conversationId, assistantMessageId };
    return written;
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stored = await Promise.race([
    storing,
    new Promise<null>((resolve) => {
      timer = setTimeout(() => { late = true; resolve(null); }, STORE_LIMIT_MS);
    }),
  ]).catch(() => null);
  clearTimeout(timer);
  if (!stored) {
    console.error('SHADOW exchange not stored', { reason: late ? 'late' : 'failed' });
    // Not waited for. Only what reached its COMMIT can stand, a failed one too (the connection lost on the way back).
    void storing.catch(() => null)
      .then(() => (written ? removeExchange(written, !input.conversationId) : undefined))
      .catch(() => console.error('SHADOW late exchange could not be taken out'));
  }
  return stored;
}

/** The answer, its question (the 'user' row one microsecond earlier), and a chat opened for them that holds nothing else. */
async function removeExchange(
  stored: { conversationId: string; assistantMessageId: string },
  newChat: boolean,
): Promise<void> {
  await withTransaction(async (client) => {
    // The lock appendConversationExchange takes. Without it the chat could go with a message that is being stored in it now.
    await client.query('select 1 from pilot.shadow_chat_sessions where conversation_id = $1 for update', [stored.conversationId]);
    await client.query(
      `delete from pilot.shadow_chat_messages m
       using pilot.shadow_chat_messages a
       where a.message_id = $1
         and m.conversation_id = a.conversation_id
         and m.created_at between a.created_at - interval '1 microsecond' and a.created_at`,
      [stored.assistantMessageId],
    );
    if (!newChat) return;
    await client.query(
      `delete from pilot.shadow_chat_sessions s
       where s.conversation_id = $1
         and not exists (select 1 from pilot.shadow_chat_messages m where m.conversation_id = s.conversation_id)`,
      [stored.conversationId],
    );
  });
}

// Shared by the synchronous exchange write above and the background
// completion write below -- the evidence claim and citation rows for an
// assistant message must be byte-identical no matter which path produced the
// answer, or restored conversations would grade the same answer two ways.
async function writeAssistantEvidenceRecords(
  client: { query: <T extends object>(text: string, params?: unknown[]) => Promise<{ rows: T[] }> },
  input: {
    actor: ActorIdentity;
    conversationId: string;
    assistantMessageId: string;
    responseState: ShadowStoredResponseState;
    evidence: {
      bundleId: string;
      availability: 'available' | 'unavailable';
      citationIds: string[];
    };
  },
): Promise<void> {
  const citationIds = [...new Set(input.evidence.citationIds)].slice(0, 8);
  const claimStatus: ShadowEvidenceClaimStatus = input.responseState === 'filtered'
    ? 'filtered'
    : citationIds.length > 0
      ? 'supported'
      : input.evidence.availability === 'unavailable'
        ? 'unavailable'
        : 'research_needed';
  const claimId = randomUUID();
  const claim = await client.query<{ claim_id: string }>(
    `insert into pilot.shadow_evidence_claims
       (claim_id, organization_id, account_id, conversation_id, assistant_message_id, bundle_id, claim_status)
     select $1, $2, $3, $4, $5, b.bundle_id, $7
     from pilot.shadow_evidence_bundles b
     where b.bundle_id = $6
       and b.organization_id = $2
       and b.account_id = $3
     returning claim_id`,
    [
      claimId,
      input.actor.organizationId,
      input.actor.accountId,
      input.conversationId,
      input.assistantMessageId,
      input.evidence.bundleId,
      claimStatus,
    ],
  );
  if (!claim.rows[0]) {
    throw new Error('SHADOW_EVIDENCE_BUNDLE_NOT_FOUND');
  }

  for (const [index, evidenceId] of citationIds.entries()) {
    const citation = await client.query<{ evidence_id: string }>(
      `insert into pilot.shadow_message_citations
         (assistant_message_id, evidence_id, bundle_id, organization_id, account_id, ordinal)
       select $1, e.evidence_id, e.bundle_id, e.organization_id, e.account_id, $6
       from pilot.shadow_evidence_items e
       where e.evidence_id = $2
         and e.bundle_id = $3
         and e.organization_id = $4
         and e.account_id = $5
       returning evidence_id`,
      [
        input.assistantMessageId,
        evidenceId,
        input.evidence.bundleId,
        input.actor.organizationId,
        input.actor.accountId,
        index + 1,
      ],
    );
    if (!citation.rows[0]) {
      throw new Error('SHADOW_EVIDENCE_CITATION_NOT_FOUND');
    }
  }
}

/**
 * Persist the user's question at enqueue time, before the background job
 * exists. The question must be durable the moment the user sends it -- a
 * queued job can fail hours later, and the conversation still has to show
 * what was asked.
 */
export async function appendUserMessage(input: {
  actor: ActorIdentity;
  conversationId: string;
  content: string;
  topic: string;
  sessionType: ShadowConversationSessionType;
}): Promise<string> {
  requireTenantOwner(input.actor);

  return withTransaction(async (client) => {
    const owned = await client.query<{ conversation_id: string }>(
      `select conversation_id
       from pilot.shadow_chat_sessions
       where conversation_id = $1
         and organization_id = $2
         and account_id = $3
         and deleted_at is null
       for update`,
      [input.conversationId, input.actor.organizationId, input.actor.accountId],
    );
    if (!owned.rows[0]) {
      throw new Error('SHADOW_CONVERSATION_NOT_FOUND');
    }

    const userMessageId = randomUUID();
    await client.query(
      `insert into pilot.shadow_chat_messages
         (message_id, conversation_id, organization_id, account_id, role, content, response_state, topic, session_type, evidence_tier, handoff, created_at)
       values ($1, $2, $3, $4, 'user', $5, null, $6, $7, null, null, statement_timestamp())`,
      [
        userMessageId,
        input.conversationId,
        input.actor.organizationId,
        input.actor.accountId,
        input.content.slice(0, 12_000),
        input.topic.replace(/\s+/g, ' ').trim().slice(0, 100) || 'general',
        input.sessionType,
      ],
    );
    await client.query(
      `update pilot.shadow_chat_sessions
       set session_type = $1, updated_at = now()
       where conversation_id = $2
         and organization_id = $3
         and account_id = $4`,
      [input.sessionType, input.conversationId, input.actor.organizationId, input.actor.accountId],
    );
    return userMessageId;
  });
}

/**
 * Persist a background completion as an assistant message, with the same
 * evidence claim and citation records the synchronous path writes. Called by
 * the job processor under the enqueuing actor's re-validated identity -- the
 * ownership predicate here is therefore the same one the live chat satisfies.
 */
/**
 * Deterministic message id for a caller that may legitimately retry.
 *
 * Formatted as a v5 UUID (version nibble 5, RFC-4122 variant) so it satisfies
 * the same validation as a random one -- isUuid() checks the version digit.
 */
function messageIdForKey(key: string): string {
  const hex = createHash('sha256').update(`shadow-assistant-message:${key}`).digest('hex');
  const version = `5${hex.slice(13, 16)}`;
  const variant = ((parseInt(hex.slice(16, 17), 16) & 0x3) | 0x8).toString(16) + hex.slice(17, 20);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${version}-${variant}-${hex.slice(20, 32)}`;
}

export async function appendAssistantMessage(input: {
  actor: ActorIdentity;
  conversationId: string;
  content: string;
  topic: string;
  sessionType: ShadowConversationSessionType;
  responseState: ShadowStoredResponseState;
  evidenceTier?: ShadowStoredEvidenceTier;
  handoff?: string;
  filterReasons?: string[];
  evidence?: {
    bundleId: string;
    availability: 'available' | 'unavailable';
    citationIds: string[];
  };
  /**
   * Makes the append idempotent (audit B1). A background job persists its
   * answer here and is marked complete afterwards; if the worker dies between
   * those two writes, the lease expires, the job is re-claimed, and the answer
   * is appended a SECOND time -- the user reads the same answer twice, from a
   * second paid model call.
   *
   * The audit's suggestion was to complete before appending, but that only
   * swaps which side loses: complete-then-crash leaves the user with no answer
   * at all. Deriving the message id from a stable key instead removes the race
   * rather than moving it, and needs no schema change because message_id is
   * already the primary key.
   */
  idempotencyKey?: string;
}): Promise<string> {
  requireTenantOwner(input.actor);

  return withTransaction(async (client) => {
    const owned = await client.query<{ conversation_id: string }>(
      `select conversation_id
       from pilot.shadow_chat_sessions
       where conversation_id = $1
         and organization_id = $2
         and account_id = $3
         and deleted_at is null
       for update`,
      [input.conversationId, input.actor.organizationId, input.actor.accountId],
    );
    if (!owned.rows[0]) {
      throw new Error('SHADOW_CONVERSATION_NOT_FOUND');
    }

    const assistantMessageId = input.idempotencyKey
      ? messageIdForKey(input.idempotencyKey)
      : randomUUID();
    // ON CONFLICT rather than a pre-SELECT: the conversation row is already
    // locked FOR UPDATE above, but the primary key is what actually makes a
    // concurrent re-claim a no-op instead of a duplicate.
    const inserted = await client.query(
      `insert into pilot.shadow_chat_messages
         (message_id, conversation_id, organization_id, account_id, role, content, response_state, topic, session_type, evidence_tier, handoff, filter_reasons, created_at)
       values ($1, $2, $3, $4, 'assistant', $5, $6, $7, $8, $9, $10, $11, statement_timestamp())
       on conflict (message_id) do nothing
       returning message_id`,
      [
        assistantMessageId,
        input.conversationId,
        input.actor.organizationId,
        input.actor.accountId,
        input.content.slice(0, 12_000),
        input.responseState,
        input.topic.replace(/\s+/g, ' ').trim().slice(0, 100) || 'general',
        input.sessionType,
        input.evidenceTier ?? null,
        input.handoff?.slice(0, 500) ?? null,
        storedFilterReasons(input.responseState, input.filterReasons),
      ],
    );
    // Already appended by an earlier attempt at the same job. Return the id
    // and write nothing further -- re-running the evidence writes would
    // duplicate the citation records the message already carries.
    if (inserted.rowCount === 0) {
      return assistantMessageId;
    }
    await client.query(
      `update pilot.shadow_chat_sessions
       set session_type = $1, updated_at = now()
       where conversation_id = $2
         and organization_id = $3
         and account_id = $4`,
      [input.sessionType, input.conversationId, input.actor.organizationId, input.actor.accountId],
    );

    if (input.evidence) {
      await writeAssistantEvidenceRecords(client, {
        actor: input.actor,
        conversationId: input.conversationId,
        assistantMessageId,
        responseState: input.responseState,
        evidence: input.evidence,
      });
    }
    return assistantMessageId;
  });
}

export async function loadConversationMessages(input: {
  actor: ActorIdentity;
  conversationId: string;
  athleteId?: string;
  limit?: number;
}): Promise<ShadowConversationMessage[]> {
  await assertConversationAccess({
    actor: input.actor,
    conversationId: input.conversationId,
    athleteId: input.athleteId,
  });
  const limit = boundedLimit(input.limit, 12, 50);
  const rows = await query<{
    message_id: string;
    role: 'user' | 'assistant';
    content: string;
    response_state: ShadowStoredResponseState | null;
    evidence_tier: ShadowStoredEvidenceTier | null;
    handoff: string | null;
    session_type: ShadowConversationSessionType | null;
    created_at: Date;
    citations: Array<{
      evidenceId: string;
      token: string;
      sourceTitle: string;
      documentName: string;
      passageSource?: string;
      passageSha?: string;
      evidenceClass?: string;
      boxingSpecificity?: string;
      authorityTier?: number;
      studyPopulation?: string;
      populationApplicability?: string;
    }>;
  }>(
    `select
       m.message_id,
       m.role,
       m.content,
       m.response_state,
       m.evidence_tier,
       m.handoff,
       m.session_type,
       m.created_at,
       coalesce(
         jsonb_agg(
           jsonb_strip_nulls(jsonb_build_object(
             'evidenceId', mc.evidence_id,
             'token', '[E:' || mc.evidence_id::text || ']',
             'sourceTitle', ls.title,
             'documentName', d.document_name,
             -- The passage, read again with everything checked again
             -- (A-Q11): both its cited source and its document's source
             -- PPBF-owned or open-licence (PASSAGE_DISPLAY_RIGHTS), gym-wide,
             -- and still servable. The text and the stored hash go to
             -- replayCitedPassage below and are never sent; null otherwise.
             'passageSource', case
               when ls.rights_status = any($5::text[]) and ds.rights_status = any($5::text[])
                and c.subject_id is null
                and ${SERVABLE_CITED_SOURCE_SQL}
                and ${SERVABLE_GYM_WIDE_LIBRARY_DOCUMENT_SQL}
               then c.text_content
             end,
             'passageSha', ei.excerpt_sha256,
             -- What grades the source on its own, for "Also cites" below.
             -- Read and dropped here; never sent.
             'evidenceClass', c.metadata->>'evidence_class',
             'boxingSpecificity', c.metadata->>'boxing_specificity',
             'authorityTier', ls.authority_tier,
             -- Shown with the grade (OD-2026-12-20-004 D24); a label, not a limit.
             'studyPopulation', ls.study_population,
             'populationApplicability', ls.population_applicability
           ))
           order by mc.ordinal
         ) filter (where mc.evidence_id is not null),
         '[]'::jsonb
       ) as citations
     from pilot.shadow_chat_messages m
     join pilot.shadow_chat_sessions s
       on s.conversation_id = m.conversation_id
       and s.organization_id = m.organization_id
       and s.account_id = m.account_id
     left join pilot.shadow_message_citations mc
       on mc.assistant_message_id = m.message_id
      and mc.organization_id = m.organization_id
      and mc.account_id = m.account_id
     left join pilot.shadow_evidence_items ei
       on ei.evidence_id = mc.evidence_id
      and ei.bundle_id = mc.bundle_id
      and ei.organization_id = mc.organization_id
      and ei.account_id = mc.account_id
     -- library_organization_id, not organization_id: the latter is the tenant
     -- whose bundle this is, and a citation of the platform evidence baseline
     -- names a row that tenant does not own. Joining on the wrong one leaves a
     -- baseline citation resolving to nothing, so the message renders with a
     -- null source title and reads as a broken citation.
     left join pilot.shadow_library_sources ls
       on ls.source_id = ei.source_id
      and ls.organization_id = ei.library_organization_id
     left join pilot.shadow_library_documents d
       on d.document_id = ei.document_id
      and d.organization_id = ei.library_organization_id
     left join pilot.shadow_library_sources ds
       on ds.source_id = d.source_id
      and ds.organization_id = d.organization_id
     left join pilot.shadow_library_chunks c
       on c.chunk_id = ei.chunk_id
      and c.organization_id = ei.library_organization_id
     where m.organization_id = $1
       and m.account_id = $2
       and m.conversation_id = $3
       and s.deleted_at is null
     group by m.message_id, m.role, m.content, m.response_state, m.evidence_tier, m.handoff, m.session_type, m.created_at
     order by m.created_at desc,
              case m.role when 'assistant' then 1 else 0 end desc,
              m.message_id desc
     limit $4`,
    [input.actor.organizationId, input.actor.accountId, input.conversationId, limit, PASSAGE_DISPLAY_RIGHTS],
  );
  return rows.reverse().map((row) => {
    const cited = Array.isArray(row.citations) ? row.citations : [];
    // "Also cites" is not stored, so the cited rows are graded again here.
    const gradeable = gradeableEvidence(cited
      .filter((citation) => typeof citation.authorityTier === 'number')
      .map((citation) => ({
        evidenceClass: citation.evidenceClass ?? null,
        boxingSpecificity: citation.boxingSpecificity ?? null,
        authorityTier: citation.authorityTier as number,
      })));
    // The badge reads "Strongest source", so a reopened answer shows the higher
    // of its stored grade and the best grade its cited rows earn now, never
    // lower than stored (Overwatch 2026-10-17, "A", under Jason's ruling on
    // audit item 11). A grade stored before the best-grade pick could name a
    // weaker source than one it cited. Answered ('ok') rows only: a withheld
    // answer keeps its stored grade, whatever it cites.
    const strongest = selectStrongestEvidence(gradeable);
    const current = strongest ? gradeCitedEvidence(strongest) : null;
    const headline = row.role === 'assistant' && row.response_state === 'ok' && row.evidence_tier && current
      ? higherTier(row.evidence_tier, current)
      : row.evidence_tier;
    // Both lines from one grading snapshot (Codex review of #1736): when today's
    // best grade is the headline, "Also cites" lists today's grades below it.
    // When a cited source was re-tiered down since, the headline is the stored
    // grade, today's grades describe another snapshot, and listing them could
    // put the same source on both lines ("Strongest source: Proven / Also cites:
    // Emerging"), so there is no line.
    const alsoCites = row.role === 'assistant' && headline && current === headline
      ? alsoCitedTiers(headline, gradeable)
      : [];
    return {
      messageId: row.message_id,
      role: row.role,
      content: row.content,
      responseState: row.response_state,
      evidenceTier: headline,
      evidenceAlsoCites: alsoCites,
      evidenceSourceGraded: row.role === 'assistant' && row.response_state === 'ok' && current !== null,
      handoff: row.handoff,
      createdAt: row.created_at.toISOString(),
      sessionType: row.session_type ?? null,
      // Named fields only: the passage source, its hash and the grading
      // fields stay on the server.
      citations: cited.map(({ evidenceId, token, sourceTitle, documentName, passageSource, passageSha, studyPopulation, populationApplicability }) => {
        const citation = {
          evidenceId, token, sourceTitle, documentName,
          studyPopulation: normalizeStudyPopulation(studyPopulation),
          populationApplicability: normalizePopulationApplicability(populationApplicability),
        };
        const excerpt = typeof passageSource === 'string' && typeof passageSha === 'string'
          ? replayCitedPassage(passageSource, passageSha)
          : undefined;
        return excerpt ? { ...citation, excerpt } : citation;
      }),
    };
  });
}

export async function listConversations(
  actor: ActorIdentity,
  requestedLimit?: number,
): Promise<ShadowConversation[]> {
  requireTenantOwner(actor);
  const limit = boundedLimit(requestedLimit, 50, 100);
  const rows = await query<{
    conversation_id: string;
    title: string;
    athlete_id: string | null;
    session_type: ShadowConversationSessionType;
    created_at: Date;
    updated_at: Date;
  }>(
    `select conversation_id, title, athlete_id, session_type, created_at, updated_at
     from pilot.shadow_chat_sessions
     where organization_id = $1
       and account_id = $2
       and deleted_at is null
     order by updated_at desc
     limit $3`,
    [actor.organizationId, actor.accountId, limit],
  );
  const authorizedRows = await Promise.all(rows.map(async (row) => {
    if (!row.athlete_id) return row;
    try {
      await assertActorCanAccessAthlete(actor, row.athlete_id);
      return row;
    } catch {
      return null;
    }
  }));
  return authorizedRows.filter((row): row is NonNullable<typeof row> => row !== null).map((row) => ({
      conversationId: row.conversation_id,
      title: row.title,
      athleteId: row.athlete_id,
      sessionType: row.session_type,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    }));
}

export async function renameConversation(
  actor: ActorIdentity,
  conversationId: string,
  title: string,
): Promise<boolean> {
  requireTenantOwner(actor);
  const normalizedTitle = title.replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!normalizedTitle) {
    throw new Error('Missing conversation title');
  }
  const rows = await query<{ conversation_id: string }>(
    `update pilot.shadow_chat_sessions
     set title = $1, updated_at = now()
     where conversation_id = $2
       and organization_id = $3
       and account_id = $4
       and deleted_at is null
     returning conversation_id`,
    [normalizedTitle, conversationId, actor.organizationId, actor.accountId],
  );
  return Boolean(rows[0]);
}

/**
 * The Delete beside one of the member's own chats.
 *
 * It used to set deleted_at and nothing else, and nothing ever removed the
 * rows, while the member was told the chat was deleted. Now, in one
 * transaction, a chat that is not flagged (no review entry or safety
 * escalation points at it) is cleared at once --
 * what the member typed deleted, SHADOW's replies kept under a token with
 * their names scrubbed -- and a flagged one is hidden from them and kept as
 * it is for two years (shadowConversationDeidentify.ts says what each step
 * is and which ruling it follows).
 *
 * Only the caller's own chat, in the caller's gym, still on their list: the
 * session row is locked first, so a turn appended at the same moment either
 * lands before (and is cleared with the rest) or finds the chat gone.
 */
export async function deleteOwnConversation(
  actor: ActorIdentity,
  conversationId: string,
): Promise<boolean> {
  requireTenantOwner(actor);
  return withTransaction(async (client) => {
    const owned = await client.query<{ conversation_id: string }>(
      `select conversation_id
       from pilot.shadow_chat_sessions
       where conversation_id = $1
         and organization_id = $2
         and account_id = $3
         and deleted_at is null
       for update`,
      [conversationId, actor.organizationId, actor.accountId],
    );
    if (!owned.rows[0]) return false;
    await clearMemberConversations(client, {
      organizationId: actor.organizationId,
      accountId: actor.accountId,
      conversationIds: [conversationId],
    });
    return true;
  });
}

/**
 * How many conversations one export carries.
 *
 * Named rather than left as a literal argument because the export now has to
 * REPORT it. listConversations caps at 100 (boundedLimit), and an export that
 * silently returned the most recent hundred of somebody's hundred and fifty
 * conversations would be a partial answer wearing the label of a complete one
 * -- the person who asked for their data would have no way to know a fifty
 * was missing.
 */
export const SHADOW_EXPORT_CONVERSATION_LIMIT = 100;

export async function exportOwnShadowData(actor: ActorIdentity) {
  requireTenantOwner(actor);
  const sessions = await listConversations(actor, SHADOW_EXPORT_CONVERSATION_LIMIT);
  /* What the account actually holds, counted rather than inferred.
     `sessions.length === limit` looks like the same signal and is not: it
     reports a truncation for somebody with exactly a hundred conversations and
     nothing missing, and it cannot see the OTHER reason a row is absent --
     listConversations drops any athlete-bearing conversation the actor can no
     longer reach (assertActorCanAccessAthlete). Two numbers say the true thing
     without either of them having to guess which reason applied. */
  const storedRows = await query<{ conversations: number }>(
    `select count(*)::int as conversations
     from pilot.shadow_chat_sessions
     where organization_id = $1
       and account_id = $2
       and deleted_at is null`,
    [actor.organizationId, actor.accountId],
  );
  const allowedConversationIds = sessions.map((session) => session.conversationId);
  const messages = await query<{
    message_id: string;
    conversation_id: string;
    role: 'user' | 'assistant';
    content: string;
    response_state: ShadowStoredResponseState | null;
    created_at: Date;
  }>(
    `select message_id, conversation_id, role, content, response_state, created_at
     from pilot.shadow_chat_messages
     where organization_id = $1
       and account_id = $2
       and conversation_id = any($3::uuid[])
     order by created_at asc,
              case role when 'user' then 0 else 1 end asc,
              message_id asc`,
    [actor.organizationId, actor.accountId, allowedConversationIds],
  );
  const corrections = await query(
    `select correction_id, fact_key, corrected_value, action, status, created_at, reviewed_at
     from pilot.shadow_chat_memory_corrections
     where organization_id = $1 and account_id = $2
     order by created_at asc`,
    [actor.organizationId, actor.accountId],
  );
  return {
    exportedAt: new Date().toISOString(),
    exportScope: 'conversation_history_only' as const,
    completeAccountExport: false,
    /* The three numbers that let a reader tell a whole export from a partial
       one. conversationsIncluded < conversationsStored means something was
       left out; WHICH reason is deliberately not asserted here, because both
       can apply at once and this function cannot tell them apart. */
    conversationLimit: SHADOW_EXPORT_CONVERSATION_LIMIT,
    conversationsStored: storedRows[0]?.conversations ?? sessions.length,
    conversationsIncluded: sessions.length,
    sessions,
    messages: messages.map((row) => ({
      ...row,
      created_at: row.created_at.toISOString(),
    })),
    corrections,
  };
}

export async function requestOwnShadowDataDeletion(
  actor: ActorIdentity,
): Promise<string> {
  requireTenantOwner(actor);
  const existing = await query<{ request_id: string }>(
    `select request_id
     from pilot.shadow_data_deletion_requests
     where organization_id = $1 and account_id = $2 and status = 'pending'
     order by requested_at desc
     limit 1`,
    [actor.organizationId, actor.accountId],
  );
  if (existing[0]) return existing[0].request_id;

  const requestId = randomUUID();
  await query(
    `insert into pilot.shadow_data_deletion_requests
       (request_id, organization_id, account_id)
     values ($1, $2, $3)`,
    [requestId, actor.organizationId, actor.accountId],
  );
  return requestId;
}

/* ---------------------------------------------------------------------------
 * THE ADMIN SIDE OF A DELETION REQUEST.
 *
 * requestOwnShadowDataDeletion above has written into
 * pilot.shadow_data_deletion_requests since the SHADOW runtime slice shipped,
 * and until now the ONLY read of that table anywhere in this repository was
 * its own idempotency check three lines up. No queue, no fulfilment, no status
 * route. The route that writes it answers `fulfillment:
 * 'manual_review_required'` -- a review nothing surfaced to anyone who could
 * perform it.
 *
 * The table already anticipated this: status carries 'approved', 'completed'
 * and 'denied' alongside 'pending', and there are completed_at and processed_by
 * columns. Nothing ever wrote them.
 *
 * WHAT COMPLETING ONE ACTUALLY DOES, and why it is not a checkbox. An admin
 * marking a row 'completed' without anything being deleted would launder
 * inaction into a green tick on a data-deletion request -- worse than the dead
 * letter it replaces, because a dead letter at least does not claim to have
 * been answered. So completion PERFORMS the deletion and records what it did.
 *
 * THE SAME AS THE DELETE BESIDE EACH CHAT (deleteOwnConversation), for every
 * chat on the account in this gym, the ones the member already deleted
 * included: a chat that is not flagged (no review entry or safety
 * escalation points at it) is cleared now (their
 * words deleted, SHADOW's replies kept under a token with their names
 * scrubbed); a flagged one is hidden and kept as it is, and the retention
 * script clears it two years after its deletion (Jason: "Delete theirs, keep
 * AI replies", "Keep until retention ends", "2 years after deletion";
 * shadowConversationDeidentify.ts). The count of each comes back, so neither
 * the admin nor the member is told more was cleared than was.
 *
 * AND THE WORDS TYPED INTO A MEMORY CORRECTION. A "replace" keeps what the
 * person typed on its row (corrected_value). Those are their own words, so
 * completing the request clears them: corrected_value is set to null on every
 * correction of theirs in this gym (lane FIX-PRIV item 5, Q4 A: Jason, "q4 A";
 * OVERWATCH comment 7449066210 on #2458). The correction RECORD is kept --
 * key, action, status and dates -- because it is what keeps a forgotten fact
 * from being learned again (ruling D1, upsertRememberedFact in
 * shadowUserProfile.ts reads only key, action and status). Nothing calls this
 * a complete erasure: the request is named for conversation history, the
 * admin is told what was cleared, and both counts come back.
 * ------------------------------------------------------------------------- */

export type ShadowDataDeletionRequestStatus = 'pending' | 'approved' | 'completed' | 'denied';

export interface ShadowDataDeletionRequest {
  requestId: string;
  accountId: string;
  status: ShadowDataDeletionRequestStatus;
  requestedAt: string;
  completedAt: string | null;
  processedBy: string | null;
  /** How many conversations the request would clear now, counted at read time. */
  conversationsPending: number;
  /** How many it would keep, flagged for review, counted at read time. */
  conversationsHeld: number;
}

function requireOrganizationAdmin(actor: ActorIdentity): void {
  requireTenantOwner(actor);
  if (!isOrganizationAdminRole(actor.role)) {
    throw new Error('Forbidden: SHADOW deletion requests are organization admin only');
  }
}

/** How many decided requests the queue shows; open ones are always read whole. */
export const SHADOW_DELETION_DECIDED_LIMIT = 200;

export interface ShadowDataDeletionQueue {
  /** Open requests (pending, approved), oldest first, then decided ones, most recently decided first. */
  items: ShadowDataDeletionRequest[];
  decidedLimit: number;
  /** More decided requests are on file than the queue shows. */
  moreDecided: boolean;
}

/**
 * The queue, for one organization.
 *
 * Every open request, however many decided ones there are: an open request
 * that falls off the list is a child's data request nobody will answer. Open
 * and decided ones are read in one statement, so a request decided while the
 * queue is read appears once, not once as waiting and once as decided.
 *
 * conversationsPending is counted per row rather than stored, because it is
 * the number an admin is about to act on and it changes while the request
 * sits: the person can delete conversations themselves in the meantime, and
 * they can start new ones. A count frozen at request time would tell an admin
 * they were clearing eleven when the row now holds three.
 */
export async function listShadowDataDeletionRequests(
  actor: ActorIdentity,
  status?: ShadowDataDeletionRequestStatus,
): Promise<ShadowDataDeletionQueue> {
  requireOrganizationAdmin(actor);
  const rows = await query<{
    request_id: string;
    account_id: string;
    status: ShadowDataDeletionRequestStatus;
    requested_at: Date;
    completed_at: Date | null;
    processed_by: string | null;
    conversations_pending: number;
    conversations_held: number;
    part: number;
  }>(
    /* Every chat still under the account, the ones the member already
       deleted included: completing the request clears those too. A chat a
       review entry or a safety escalation points at is counted apart,
       because it is kept. */
    `with open_requests as (
       select r.*, 0 as part
         from pilot.shadow_data_deletion_requests r
        where r.organization_id = $1
          and r.status in ('pending', 'approved')
          and ($2::text is null or r.status = $2)
     ), decided_requests as (
       select r.*, 1 as part
         from pilot.shadow_data_deletion_requests r
        where r.organization_id = $1
          and r.status in ('completed', 'denied')
          and ($2::text is null or r.status = $2)
        order by r.completed_at desc nulls last, r.request_id desc
        limit $3
     ), chosen as (
       select * from open_requests
       union all
       select * from decided_requests
     )
     select r.request_id,
            r.account_id,
            r.status,
            r.requested_at,
            r.completed_at,
            r.processed_by,
            (
              select count(*)::int
              from pilot.shadow_chat_sessions s
              where s.organization_id = r.organization_id
                and s.account_id = r.account_id
                and not exists (select 1 from pilot.shadow_human_review_queue q
                                 where q.conversation_id = s.conversation_id)
                and not exists (select 1 from pilot.safety_escalations e
                                 where e.organization_id = s.organization_id
                                   and lower(e.metadata->>'conversation_id') = s.conversation_id::text)
                and s.subject_deleted_at is null
            ) as conversations_pending,
            (
              select count(*)::int
              from pilot.shadow_chat_sessions s
              where s.organization_id = r.organization_id
                and s.account_id = r.account_id
                and (exists (select 1 from pilot.shadow_human_review_queue q
                              where q.conversation_id = s.conversation_id)
                     or exists (select 1 from pilot.safety_escalations e
                                 where e.organization_id = s.organization_id
                                   and lower(e.metadata->>'conversation_id') = s.conversation_id::text)
                     or s.subject_deleted_at is not null)
            ) as conversations_held,
            r.part
       from chosen r
      order by r.part,
               case when r.part = 0 then r.requested_at end asc,
               case when r.part = 0 then r.request_id end asc,
               case when r.part = 1 then r.completed_at end desc nulls last,
               case when r.part = 1 then r.request_id end desc`,
    // One more decided row than is shown: it only says there are more.
    [actor.organizationId, status ?? null, SHADOW_DELETION_DECIDED_LIMIT + 1],
  );
  const decided = rows.filter((row) => row.part === 1);
  const shown = rows.filter((row) => row.part === 0).concat(decided.slice(0, SHADOW_DELETION_DECIDED_LIMIT));
  const items = shown.map((row) => ({
    requestId: row.request_id,
    accountId: row.account_id,
    status: row.status,
    requestedAt: row.requested_at.toISOString(),
    completedAt: row.completed_at ? row.completed_at.toISOString() : null,
    processedBy: row.processed_by,
    conversationsPending: row.conversations_pending,
    conversationsHeld: row.conversations_held,
  }));
  return {
    items,
    decidedLimit: SHADOW_DELETION_DECIDED_LIMIT,
    moreDecided: decided.length > SHADOW_DELETION_DECIDED_LIMIT,
  };
}

/**
 * The audit row for a decision, written on the decision's own transaction:
 * the decision and its record are saved together or not at all.
 *
 * The COUNT, not the conversations. An audit row recording which
 * conversations were cleared would carry a list of a person's chat session
 * ids into a table read by more people than the chat ever was --
 * republishing the shape of what they asked to have removed. How many is the
 * fact an auditor needs; which ones is not.
 */
async function auditDecision(
  client: PoolClient,
  actor: ActorIdentity,
  action: 'complete' | 'deny',
  outcome: ShadowDataDeletionOutcome,
): Promise<void> {
  await writePilotAuditEvent({
    event_type: 'update',
    actor_account_id: actor.accountId,
    actor_role: actor.role,
    organization_id: actor.organizationId,
    entity_type: 'shadow_data_deletion_request',
    entity_id: outcome.requestId,
    details: {
      action,
      conversations_cleared: outcome.conversationsCleared,
      conversations_held: outcome.conversationsHeld,
      // How many typed correction texts were cleared; never the text or the keys.
      correction_texts_cleared: outcome.correctionTextsCleared,
    },
    shadow_mirror: false,
  }, client);
}

export interface ShadowDataDeletionOutcome {
  requestId: string;
  status: ShadowDataDeletionRequestStatus;
  /** Conversations this call cleared. Zero is a real answer. */
  conversationsCleared: number;
  /** Conversations this call kept, flagged for review. */
  conversationsHeld: number;
  /** Memory corrections whose typed text this call cleared; the records are kept. */
  correctionTextsCleared: number;
}

/**
 * Fulfil a request: clear the conversations, then record that it happened.
 *
 * In one transaction, the audit row included. A 'completed' request standing over conversations that
 * are still there, because the clearing failed after the mark, is the wrong
 * direction for a data-deletion record to be wrong in; here either both
 * happen or neither does.
 *
 * The status guard is part of the UPDATE, not a read-then-write: two admins
 * working the same queue would otherwise both pass a check and both clear,
 * and the second would report a second deletion that did not happen.
 */
export async function completeShadowDataDeletionRequest(
  actor: ActorIdentity,
  requestId: string,
): Promise<ShadowDataDeletionOutcome> {
  requireOrganizationAdmin(actor);

  return withTransaction(async (client) => {
    const claimed = await client.query<{ account_id: string }>(
      `update pilot.shadow_data_deletion_requests
          set status = 'completed',
              completed_at = now(),
              processed_by = $3
        where request_id = $1
          and organization_id = $2
          and status in ('pending', 'approved')
      returning account_id`,
      [requestId, actor.organizationId, actor.accountId],
    );
    const accountId = claimed.rows[0]?.account_id;
    if (!accountId) throw new Error('SHADOW_DELETION_REQUEST_NOT_ACTIONABLE');

    // The account the CLAIMED ROW names, in the admin's own gym; never
    // anything the caller passed.
    const owned = await client.query<{ conversation_id: string }>(
      `select conversation_id
         from pilot.shadow_chat_sessions
        where organization_id = $1
          and account_id = $2`,
      [actor.organizationId, accountId],
    );
    const outcome = await clearMemberConversations(client, {
      organizationId: actor.organizationId,
      accountId,
      conversationIds: owned.rows.map((row) => row.conversation_id),
    });

    // The words they typed into a memory correction, in this gym. Only the
    // text: the record stays, so a forgotten fact is still not learned again
    // (ruling D1). Same account, same gym, same transaction as the claim.
    const typed = await client.query(
      `update pilot.shadow_chat_memory_corrections
          set corrected_value = null
        where organization_id = $1
          and account_id = $2
          and corrected_value is not null`,
      [actor.organizationId, accountId],
    );

    const result: ShadowDataDeletionOutcome = {
      requestId,
      status: 'completed',
      conversationsCleared: outcome.cleared,
      conversationsHeld: outcome.held,
      correctionTextsCleared: typed.rowCount ?? 0,
    };
    await auditDecision(client, actor, 'complete', result);
    return result;
  });
}

/**
 * Refuse a request, on the record.
 *
 * Denying is a real outcome and needs the same processed_by the completion
 * gets: "nobody ever looked at it" and "an admin considered it and said no"
 * are different facts about a child's data request, and a queue that can only
 * complete quietly turns the second into the first.
 */
export async function denyShadowDataDeletionRequest(
  actor: ActorIdentity,
  requestId: string,
): Promise<ShadowDataDeletionOutcome> {
  requireOrganizationAdmin(actor);
  return withTransaction(async (client) => {
    const denied = await client.query<{ request_id: string }>(
      `update pilot.shadow_data_deletion_requests
          set status = 'denied',
              completed_at = now(),
              processed_by = $3
        where request_id = $1
          and organization_id = $2
          and status in ('pending', 'approved')
      returning request_id`,
      [requestId, actor.organizationId, actor.accountId],
    );
    if (!denied.rows[0]) throw new Error('SHADOW_DELETION_REQUEST_NOT_ACTIONABLE');
    const result: ShadowDataDeletionOutcome = {
      requestId, status: 'denied', conversationsCleared: 0, conversationsHeld: 0, correctionTextsCleared: 0,
    };
    await auditDecision(client, actor, 'deny', result);
    return result;
  });
}

/**
 * The requester's own view of where their request stands.
 *
 * Without this a person clicks "request deletion", reloads the page, and has
 * no way to tell whether they ever asked. Self-scoped: it reads the caller's
 * own rows and takes no account id.
 */
export async function getOwnShadowDataDeletionRequest(
  actor: ActorIdentity,
): Promise<Omit<ShadowDataDeletionRequest, 'accountId'> | null> {
  requireTenantOwner(actor);
  const rows = await query<{
    request_id: string;
    status: ShadowDataDeletionRequestStatus;
    requested_at: Date;
    completed_at: Date | null;
  }>(
    `select request_id, status, requested_at, completed_at
       from pilot.shadow_data_deletion_requests
      where organization_id = $1 and account_id = $2
      order by requested_at desc
      limit 1`,
    [actor.organizationId, actor.accountId],
  );
  const row = rows[0];
  if (!row) return null;
  // No accountId (F-119): it is the caller's own, nothing reads it back, and
  // a parent's is email-shaped.
  return {
    requestId: row.request_id,
    status: row.status,
    requestedAt: row.requested_at.toISOString(),
    completedAt: row.completed_at ? row.completed_at.toISOString() : null,
    /* Deliberately withheld from the requester. processed_by names the admin
       who handled it, and which member of staff read a child's deletion
       request is not the child's business to be told -- the fact that a person
       handled it is, and the status carries that. */
    processedBy: null,
    conversationsPending: 0,
    conversationsHeld: 0,
  };
}

/**
 * Apply a person's own SHADOW memory correction, and record it.
 *
 * It used to record it and nothing more: the row was written `pending`, the
 * route answered "pending_review", and nothing anywhere read the row or
 * removed the fact, so the fact went on feeding that person's prompts
 * (CL-C10, 2026-10-05 audit). For an account that may belong to a child, a
 * memory the person cannot correct is the defect forgetRememberedFact was
 * written to end.
 *
 * Both actions now remove the named fact from the requester's OWN profile
 * (account and organization, both) in the same transaction as the row, which
 * is written `applied`. A replace's corrected value is kept on the row and is
 * NOT written into remembered_facts: the prompt presents those as
 * "observations, not settings this person chose", and a value the person
 * typed would make that line false (overwatch's ruling, option A). The
 * removal is one statement, and it holds the profile row's lock until this
 * transaction commits; upsertRememberedFact reads with FOR UPDATE, so a
 * learning-loop write that starts meanwhile waits and keeps the removal
 * instead of writing back an array read before it.
 */
export async function submitMemoryCorrection(input: {
  actor: ActorIdentity;
  factKey: string;
  correctedValue?: string;
  action: 'replace' | 'forget';
}): Promise<{ correctionId: string; status: 'applied'; factRemoved: boolean }> {
  requireTenantOwner(input.actor);
  if (input.actor.role === 'board') {
    throw new Error('Forbidden: board role cannot access account-level SHADOW memory');
  }
  const factKey = input.factKey.replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!factKey) throw new Error('Missing SHADOW memory fact key');
  if (input.action === 'replace' && !input.correctedValue?.trim()) {
    throw new Error('Missing corrected SHADOW memory value');
  }

  const correctionId = randomUUID();
  return withTransaction(async (client) => {
    const removed = await client.query(
      `update pilot.shadow_user_profiles
          set remembered_facts = coalesce(
                (select jsonb_agg(remembered.fact order by remembered.position)
                   from jsonb_array_elements(remembered_facts) with ordinality as remembered(fact, position)
                  where remembered.fact->>'key' is distinct from $3),
                '[]'::jsonb),
              updated_at = now()
        where account_id = $1
          and organization_id = $2
          and exists (
            select 1 from jsonb_array_elements(remembered_facts) as remembered(fact)
             where remembered.fact->>'key' = $3
          )`,
      [input.actor.accountId, input.actor.organizationId, factKey],
    );
    await client.query(
      `insert into pilot.shadow_chat_memory_corrections
         (correction_id, organization_id, account_id, fact_key, corrected_value, action, status)
       values ($1, $2, $3, $4, $5, $6, 'applied')`,
      [
        correctionId,
        input.actor.organizationId,
        input.actor.accountId,
        factKey,
        input.action === 'replace' ? input.correctedValue?.trim().slice(0, 2_000) ?? null : null,
        input.action,
      ],
    );
    return { correctionId, status: 'applied' as const, factRemoved: (removed.rowCount ?? 0) > 0 };
  });
}

/** One remembered fact as its owner reads it (MEM-1). No weight: it is a sort key, never shown. */
export interface OwnRememberedFact {
  key: string;
  /** Null when the stored value is not text: unknown, never shown as a value. */
  value: string | null;
  support: FactSupport;
  /** Null on facts written before 2026-08-23, which carry no first sighting. */
  firstObservedAt: string | null;
  updatedAt: string | null;
}

/**
 * What SHADOW remembers about the caller, so they can forget or replace it.
 *
 * Gated exactly like submitMemoryCorrection beside it (OVERWATCH GO on #2393,
 * Q2 A): the caller's own account in the caller's own organization, board
 * refused, and no parameter that could name anybody else. A Forget button
 * needs the fact's key, and before this nothing showed a person their keys.
 *
 * The stored `confidence` is a hand-picked sort key that is never rendered
 * (shadowUserProfile.ts); it does not leave the server. Support is the
 * observation count in words, the same words the prompt uses.
 */
export async function listOwnRememberedFacts(actor: ActorIdentity): Promise<OwnRememberedFact[]> {
  requireTenantOwner(actor);
  if (actor.role === 'board') {
    throw new Error('Forbidden: board role cannot access account-level SHADOW memory');
  }
  const rows = await query<{ remembered_facts: unknown }>(
    `select remembered_facts
       from pilot.shadow_user_profiles
      where account_id = $1
        and organization_id = $2`,
    [actor.accountId, actor.organizationId],
  );
  const stored = rows[0]?.remembered_facts;
  if (!Array.isArray(stored)) return [];

  const facts: OwnRememberedFact[] = [];
  for (const entry of stored) {
    if (typeof entry !== 'object' || entry === null) continue;
    const fact = entry as Record<string, unknown>;
    // The key is what a correction names; without one there is nothing to forget.
    if (typeof fact.key !== 'string' || !fact.key.trim()) continue;
    facts.push({
      key: fact.key,
      value: typeof fact.value === 'string' ? fact.value : null,
      support: describeFactSupport(typeof fact.observationCount === 'number' ? fact.observationCount : undefined),
      firstObservedAt: typeof fact.firstObservedAt === 'string' ? fact.firstObservedAt : null,
      updatedAt: typeof fact.updatedAt === 'string' ? fact.updatedAt : null,
    });
  }
  return facts;
}

export async function queueHumanReview(input: {
  organizationId: string;
  accountId: string;
  conversationId?: string;
  category: string;
  severity: 'moderate' | 'high' | 'critical';
  summary: string;
  metadata?: Record<string, unknown>;
  /**
   * 'overflow': the row came in after the hourly review allowance was used up and goes on the
   * Overflow list (OD-2026-12-20-002). Omitted: the normal list -- the insert names no list and
   * the column's default, 'within', applies, exactly as before Overflow B.
   */
  reviewAllowance?: 'overflow';
}): Promise<string> {
  if (!input.organizationId.trim() || !input.accountId.trim()) {
    throw new Error('Forbidden: SHADOW review requires an organization-scoped account');
  }
  const reviewId = randomUUID();
  const insert = (conversationId: string | null) => query(
    input.reviewAllowance === 'overflow'
      ? `insert into pilot.shadow_human_review_queue
           (review_id, organization_id, conversation_id, account_id, category, severity, summary, metadata,
            review_allowance)
         values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, 'overflow')`
      : `insert into pilot.shadow_human_review_queue
       (review_id, organization_id, conversation_id, account_id, category, severity, summary, metadata)
     values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
    [
      reviewId,
      input.organizationId,
      conversationId,
      input.accountId,
      input.category.slice(0, 100),
      input.severity,
      input.summary.slice(0, 1_000),
      JSON.stringify(input.metadata ?? {}),
    ],
  );
  try {
    await insert(input.conversationId ?? null);
  } catch (error) {
    /* THE CHAT WAS CLEARED IN BETWEEN. The chat route writes this row at the
       end of the request, after the exchange is stored, and the job
       processor after its job completes; a chat cleared in that gap
       (shadowConversationDeidentify.ts, "RACES") has moved to a new id, so
       the old id fails the foreign key. The row is a review record (a
       safety one, or the operational one the table cannot tell apart from
       it): it is kept, without the chat, as a ticket whose exchange is not
       recorded (loadHumanReviewExchange answers 'no_message_on_ticket').
       Only that one constraint; anything else throws as before. */
    const code = (error as { code?: unknown })?.code;
    const constraint = String((error as { constraint?: unknown })?.constraint ?? '');
    if (!input.conversationId || code !== '23503' || !constraint.includes('conversation_id')) throw error;
    await insert(null);
  }
  return reviewId;
}

/** `after` names no review row of this organization: the caller's page position is gone. */
export class ShadowReviewCursorNotFound extends Error {
  constructor() {
    super('SHADOW_REVIEW_CURSOR_NOT_FOUND');
    this.name = 'ShadowReviewCursorNotFound';
  }
}

/**
 * Who a review ticket is about, or who last touched it, as the gym has them recorded: columns
 * for a select list over pilot.shadow_human_review_queue q, for the person in
 * `q.<accountColumn>`. `<prefix>_role` is the account's role in the ticket's organization (the
 * lookup the exchange read makes). The three names are the athlete record behind an athlete's
 * login (only while the login is an athlete's: a login re-roled to guardian or staff may still
 * hold the child's athlete_id), the name the gym typed for a staff member (storedStaffNameSql,
 * behind its own gate) and the guardian's parent record; for the ticket's person, the athlete
 * record's date of birth comes with its name, for the age band. Every one is read in the ticket's own organization, which the
 * caller has bound to the session's gym, so one gym never reads a name another gym recorded. A
 * person marked deleted (accountNotDeletedSql, deletion Scope B) is named by none of them.
 * No name falls back to the login: a person with no recorded name is shown by role alone. The
 * account id (in this app, the login) comes back as `<prefix>_account_id` only for
 * bareTypedStaffName's own-id rule; listHumanReviews never sends it.
 */
function reviewPersonColumnsSql(accountColumn: 'account_id' | 'reviewed_by', prefix: 'person' | 'reviewer'): string {
  const account = `q.${accountColumn}`;
  const live = accountNotDeletedSql('q', accountColumn);
  const athleteRecord = (column: string) => `case when ${live} then
            (select ${column}
               from pilot.accounts rp_acc
               join pilot.athletes rp_ath
                 on rp_ath.organization_id = rp_acc.organization_id and rp_ath.athlete_id = rp_acc.athlete_id
              where rp_acc.account_id = ${account} and rp_acc.organization_id = q.organization_id
                and rp_acc.role = 'athlete')
          end`;
  return `${account} as ${prefix}_account_id,
          (select rp_acc.role from pilot.accounts rp_acc
             where rp_acc.account_id = ${account} and rp_acc.organization_id = q.organization_id) as ${prefix}_role,
          ${athleteRecord('rp_ath.full_name')} as ${prefix}_athlete_name,
          ${prefix === 'person' ? `${athleteRecord(`to_char(rp_ath.dob, 'YYYY-MM-DD')`)} as person_athlete_dob,` : ''}
          case when ${live} then ${storedStaffNameSql('q.organization_id', account)} end as ${prefix}_staff_name,
          case when ${live} then
            (select min(rp_par.full_name)
               from pilot.parents rp_par
              where rp_par.organization_id = q.organization_id and rp_par.account_id = ${account})
          end as ${prefix}_parent_name`;
}

interface RecordedNames {
  athlete_name: string | null;
  staff_name: string | null;
  parent_name: string | null;
}

/**
 * One name from the recorded ones: the athlete record, then the typed staff name (read through
 * bareTypedStaffName, as every staff list reads it: it drops a name with an "@" in it, which
 * reads like a login address, and the person's own account id), then the parent record. Null
 * when none is recorded; the screen then says so beside the role.
 */
function recordedReviewPersonName(names: RecordedNames, accountId: string | null): string | null {
  const athlete = names.athlete_name?.trim();
  if (athlete) return athlete;
  const staff = bareTypedStaffName(names.staff_name, accountId ?? undefined);
  if (staff) return staff;
  return names.parent_name?.trim() || null;
}

/**
 * The ticket's own columns as the list selects them: account_id and reviewed_by only inside the
 * person columns (PersonColumns, for the name helper) and as a yes/no, never as a field to send.
 */
type HumanReviewRow = {
  review_id: string;
  conversation_id: string | null;
  category: string;
  severity: 'moderate' | 'high' | 'critical';
  summary: string;
  status: ShadowReviewStatus;
  metadata: Record<string, unknown> | null;
  reviewed: boolean;
  reviewed_at: Date | string | null;
  created_at: Date | string;
};

type PersonColumns<P extends string> = {
  [K in `${P}_account_id` | `${P}_role` | `${P}_athlete_name` | `${P}_staff_name` | `${P}_parent_name`]: string | null;
};

/**
 * How far before its ticket the words behind it can be, when nothing stored says when they were:
 * the longest life of a background job plus an hour. A job lives at most 168 hours
 * (normalizeJobTtlHours, shadowJobQueue.ts:450-454) and is claimed only before it expires
 * (:700); its 300-second lease (:447) is set once, at the claim (:725), and completion needs it
 * live (:780). The question is stored just before the job is queued (chat/route.ts appendUserMessage,
 * then executeHeavyBagAsync) and the ticket is written just after completion
 * (shadowJobProcessor.ts), so the hour covers the lease and the seconds on either side.
 */
const REVIEW_WORDS_WINDOW_MS = (168 + 1) * 60 * 60 * 1000;

/**
 * Taken off every reading instant: the question is stored a few milliseconds before the job it
 * queues starts, and a minute covers that gap with room. It only ever makes a reading younger.
 */
const REVIEW_WORDS_MARGIN_MS = 60 * 1000;

/**
 * The instant the list reads a ticket's age band at. ONE RULE: the earliest instant the words
 * behind the ticket can have been written, because age only goes up, so the earliest instant
 * gives the younger reading and a minor's words never read adult.
 *  0. FAIL CLOSED: the answer the ticket names is stored but its conversation's row is not
 *     found. That row cannot be missing while its messages exist (they cascade with it), so an
 *     input vanished between reads or the data is inconsistent: null, no instant, and the band
 *     reads under 18 (reviewTicketAgeBand). Never the answer's own time.
 *  1. The answer the ticket names, when it is still stored: the time of the question paired with
 *     it (the latest 'user' row of the conversation at or before the answer); with no question
 *     row, the conversation's start (no question in it is older); exactly as
 *     loadHumanReviewExchange reads it, so the list and the exchange panel agree. On the synchronous path the question is one microsecond before its answer; on the
 *     background Heavy Bag path the answer is stored when the job finishes, which can be up to
 *     the job's life after the question, so the answer's own time could read adult for a
 *     question asked before an 18th birthday.
 *  2. Otherwise (the ticket names no answer, or the answer is gone), the start of the ticket's
 *     conversation, when its row is still stored: no words in it are older than that.
 *  3. Otherwise (the chat was cleared before the ticket was written, or purged since),
 *     REVIEW_WORDS_WINDOW_MS before the ticket.
 * Then, when the ticket names a background job (metadata.jobId, uuid-shaped), the earlier of
 * that instant and the job's own start, read in the ticket's own organization and account. The
 * question is stored just before its job is queued, so the job's start is the question's time to
 * within milliseconds; the paired question can be later than that, when a second question was
 * stored while the job was pending. When the job's row is gone (purged 30 days after it ends,
 * purgeTerminalShadowJobs in shadowJobQueue.ts, or deleted with its chat), the conversation's
 * start stands in for it, when that row is still stored: no question in it is older.
 * Last, REVIEW_WORDS_MARGIN_MS (a minute) earlier than all of that.
 * The cost, in the direction OD-2026-10-04-010 sets (unknown age is treated as a minor's): a
 * background question asked before an 18th birthday and answered after it reads under 18, and so
 * do words written within a minute after an 18th birthday, a ticket with no stored answer written
 * within 169 hours of one or in a conversation begun before it, and a ticket whose job row is gone
 * in a conversation begun before it.
 */
function reviewTicketWordsInstant(
  questionAt: Date | string | null,
  answerAt: Date | string | null,
  conversationAt: Date | string | null,
  ticketAt: Date | string,
  jobAt: Date | string | null,
  namesJob: boolean,
): Date | null {
  let words: Date;
  if (answerAt !== null) {
    if (conversationAt === null) return null; // step 0
    words = new Date(questionAt ?? conversationAt);
  } else if (conversationAt !== null) {
    words = new Date(conversationAt);
  } else {
    words = new Date(new Date(ticketAt).getTime() - REVIEW_WORDS_WINDOW_MS);
  }
  const jobStart = jobAt ?? (namesJob ? conversationAt : null);
  return new Date(earlierOf(words, jobStart).getTime() - REVIEW_WORDS_MARGIN_MS);
}

/** Whether a ticket names a background job: a uuid-shaped metadata.jobId, as the reads match it. */
function namesBackgroundJob(metadata: Record<string, unknown> | null): boolean {
  const jobId = metadata?.jobId;
  return typeof jobId === 'string' && UUID_SHAPE.test(jobId);
}

/** The earlier of an instant and a background job's start (or what stands in for it), when known. */
function earlierOf(words: Date, jobAt: Date | string | null): Date {
  if (jobAt === null) return words;
  const job = new Date(jobAt);
  return job.getTime() < words.getTime() ? job : words;
}

/**
 * The age band of the person a ticket is about, when their record carries a date of birth: only
 * an athlete record does. Read as loadHumanReviewExchange reads it (isMinor; a missing date of
 * birth is 'age_not_on_record', never adult), at the instant reviewTicketWordsInstant gives. An
 * athlete login whose record cannot be read here (none, or deleted) is 'age_not_on_record' too,
 * which the screen reads as under 18 (OD-2026-10-04-010). Null for anyone else (a guardian, a
 * coach). With no instant (reviewTicketWordsInstant step 0: an input vanished), under 18.
 */
function reviewTicketAgeBand(
  role: string | null,
  athleteName: string | null,
  dob: string | null,
  at: Date | null,
): ShadowReviewSubjectAgeBand | null {
  if (athleteName === null) return role === 'athlete' ? 'age_not_on_record' : null;
  if (!dob) return 'age_not_on_record';
  return subjectAgeBandAt(dob, at);
}

/** The band from a date of birth at an instant; with no instant, under 18 (fail closed). */
function subjectAgeBandAt(dob: string, at: Date | null): 'under_18' | 'adult' {
  return at === null || isMinor(dob, at) ? 'under_18' : 'adult';
}

/**
 * A ticket as the review screen reads it. EXPLICIT ALLOWLIST: listHumanReviews sets each of
 * these fields by name and nothing else. In this app an account id is the login address, so
 * neither the ticket's account_id nor reviewed_by is sent: the person and whoever last touched
 * the ticket are given by recorded name and role, and `reviewed` says whether anyone has.
 */
export interface ShadowHumanReviewListItem extends HumanReviewRow {
  account_name: string | null;
  account_role: string | null;
  account_age_band: ShadowReviewSubjectAgeBand | null;
  reviewer_name: string | null;
  reviewer_role: string | null;
}

/**
 * One page of one review list, in triage order: critical -> high -> moderate, oldest first
 * within a severity, then review_id, so rows that share a severity and a created_at still have
 * one order and a page boundary never drops or repeats one.
 *
 * `after` is the review_id of the last row of the previous page. The position is compared IN SQL
 * against that row's own stored values, never against a value round-tripped through JavaScript:
 * a Date keeps milliseconds and created_at has microseconds (see loadHumanReviewExchange).
 *
 * Each row carries the person's recorded name and role, and the last reviewer's
 * (reviewPersonColumnsSql), so the screen never has to print a login to say who a ticket is about.
 */
export async function listHumanReviews(
  organizationId: string,
  status: ShadowReviewStatus = 'open',
  options: { list?: ShadowReviewList; after?: string } = {},
): Promise<ShadowHumanReviewListItem[]> {
  if (!organizationId.trim()) {
    throw new Error('Forbidden: SHADOW reviews require an organization');
  }
  const allowance = options.list === 'overflow' ? 'overflow' : 'within';
  const after = options.after ?? null;
  if (after !== null) {
    const cursor = await query(
      `select 1 from pilot.shadow_human_review_queue where review_id = $1 and organization_id = $2`,
      [after, organizationId],
    );
    if (!cursor[0]) throw new ShadowReviewCursorNotFound();
  }
  // The answer the ticket names, found exactly as loadHumanReviewExchange finds it: the
  // metadata's assistantMessageId, only when it is uuid-shaped, in the ticket's own conversation
  // and organization. message_id is the primary key, so this is one row or none.
  const namedAnswerAt = `(select ans.created_at
               from pilot.shadow_chat_messages ans
              where ans.message_id = case when q.metadata->>'assistantMessageId' ~* $5
                                          then (q.metadata->>'assistantMessageId')::uuid end
                and ans.conversation_id = q.conversation_id
                and ans.organization_id = q.organization_id
                and ans.role = 'assistant')`;
  const rows = await query<
    HumanReviewRow
    & PersonColumns<'person'>
    & {
      person_athlete_dob: string | null;
      question_created_at: Date | string | null;
      answer_created_at: Date | string | null;
      conversation_created_at: Date | string | null;
      job_created_at: Date | string | null;
    }
    & PersonColumns<'reviewer'>
  >(
    // ONE STATEMENT, so one snapshot: under READ COMMITTED every subquery below sees the database
    // as of the moment this statement began, and no purge can land between them.
    // answer_created_at: the named answer's time; question_created_at: the latest 'user' row of
    // that conversation at or before it, compared in SQL against the answer's own created_at
    // (microseconds, see loadHumanReviewExchange); conversation_created_at: that conversation's
    // start, in the same organization; job_created_at: the start of the background job the ticket
    // names (metadata.jobId, uuid-shaped only), in the ticket's own organization and account. All
    // only for the age band (reviewTicketWordsInstant).
    `select q.review_id, q.conversation_id, q.category, q.severity, q.summary,
            q.status, q.metadata, q.reviewed_by is not null as reviewed, q.reviewed_at, q.created_at,
            ${namedAnswerAt} as answer_created_at,
            (select max(qu.created_at)
               from pilot.shadow_chat_messages qu
              where qu.conversation_id = q.conversation_id
                and qu.organization_id = q.organization_id
                and qu.role = 'user'
                and qu.created_at <= ${namedAnswerAt}) as question_created_at,
            (select conv.created_at
               from pilot.shadow_chat_sessions conv
              where conv.conversation_id = q.conversation_id
                and conv.organization_id = q.organization_id) as conversation_created_at,
            (select j.created_at
               from pilot.shadow_jobs j
              where j.job_id = case when q.metadata->>'jobId' ~* $5
                                    then (q.metadata->>'jobId')::uuid end
                and j.organization_id = q.organization_id
                and j.account_id = q.account_id) as job_created_at,
            ${reviewPersonColumnsSql('account_id', 'person')},
            ${reviewPersonColumnsSql('reviewed_by', 'reviewer')}
     from pilot.shadow_human_review_queue q
     where q.organization_id = $1 and q.status = $2 and q.review_allowance = $3
       and ($4::uuid is null
            or (case q.severity when 'critical' then 0 when 'high' then 1 else 2 end, q.created_at, q.review_id)
               > (select case c.severity when 'critical' then 0 when 'high' then 1 else 2 end, c.created_at, c.review_id
                    from pilot.shadow_human_review_queue c
                   where c.review_id = $4 and c.organization_id = $1))
     order by
       case q.severity when 'critical' then 0 when 'high' then 1 else 2 end,
       q.created_at asc,
       q.review_id asc
     limit ${SHADOW_REVIEW_PAGE_SIZE}`,
    [organizationId, status, allowance, after, UUID_SHAPE.source],
  );
  // Field by field (ShadowHumanReviewListItem): nothing the row carries is passed on unnamed.
  return rows.map((row): ShadowHumanReviewListItem => ({
    review_id: row.review_id,
    conversation_id: row.conversation_id,
    category: row.category,
    severity: row.severity,
    summary: row.summary,
    status: row.status,
    metadata: row.metadata,
    reviewed: row.reviewed === true,
    reviewed_at: row.reviewed_at,
    created_at: row.created_at,
    account_name: recordedReviewPersonName({
      athlete_name: row.person_athlete_name, staff_name: row.person_staff_name, parent_name: row.person_parent_name,
    }, row.person_account_id),
    account_role: row.person_role,
    account_age_band: reviewTicketAgeBand(
      row.person_role,
      row.person_athlete_name,
      row.person_athlete_dob,
      reviewTicketWordsInstant(
        row.question_created_at, row.answer_created_at, row.conversation_created_at, row.created_at, row.job_created_at,
        namesBackgroundJob(row.metadata),
      ),
    ),
    reviewer_name: row.reviewed === true
      ? recordedReviewPersonName({
        athlete_name: row.reviewer_athlete_name, staff_name: row.reviewer_staff_name, parent_name: row.reviewer_parent_name,
      }, row.reviewer_account_id)
      : null,
    reviewer_role: row.reviewed === true ? row.reviewer_role : null,
  }));
}

export type ShadowReviewSubjectAgeBand = 'under_18' | 'adult' | 'age_not_on_record';

export interface ShadowReviewExchangeMessage {
  messageId: string;
  content: string;
  createdAt: string;
}

/**
 * What a reviewer may read behind one human-review ticket: the single flagged
 * question and answer, labelled with who asked, and nothing else from the chat
 * (OD-2026-10-07-009 question card 2 item 4, Jason: "That one exchange").
 *
 * `recorded: false` is the honest answer for a ticket that cannot name its
 * exchange: a ticket written when the request was throttled, queued or met by
 * an unready runtime stores no message; a ticket written before the async job
 * processor recorded its message id has none; and a conversation purged under
 * retention leaves the ticket but not the rows.
 */
export type ShadowReviewExchange =
  | {
      recorded: true;
      /** No account id: in this app it is the login address. The audit row keeps it (subjectAccountId). */
      subject: { role: string | null; ageBand: ShadowReviewSubjectAgeBand };
      userMessage: ShadowReviewExchangeMessage | null;
      assistantMessage: ShadowReviewExchangeMessage & { responseState: ShadowStoredResponseState | null };
    }
  | { recorded: false; reason: 'no_message_on_ticket' | 'messages_not_found' };

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Reads the one exchange a ticket points at, and records the read.
 *
 * BOUNDED BY CONSTRUCTION. Every row this touches is reached through the
 * ticket: the ticket's own organization and conversation bound the assistant
 * message, which is the one id the ticket's metadata names; the user message
 * is the single latest 'user' row in that same conversation at or before it.
 * A caller cannot supply a message id, a conversation id, or an offset. The
 * neighbours of the exchange, and the rest of the conversation, are not
 * selected by any statement here -- shadowConversations.test.ts widens these
 * predicates and watches the suite go red.
 *
 * THE AUDIT ROW IS ON THE SAME TRANSACTION as the reads: a read that happened
 * is recorded, and a read whose record could not be written did not happen
 * (the transaction rolls back and the caller gets the error, not the words).
 * The row is a plain pilot.audit_events entry and is not mirrored into the
 * SHADOW event or telemetry streams: who read a member's words belongs in the
 * audit table and nowhere that fans out.
 *
 * Returns null when the ticket is not this organization's (the route answers
 * 404 and says nothing about whether it exists elsewhere).
 */
export async function loadHumanReviewExchange(input: {
  organizationId: string;
  reviewId: string;
  reader: { accountId: string; role: PilotRole };
}): Promise<ShadowReviewExchange | null> {
  if (!input.organizationId.trim() || !input.reader.accountId.trim()) {
    throw new Error('Forbidden: SHADOW review requires an organization-scoped account');
  }
  return withTransaction(async (client) => {
    // ONE SNAPSHOT for every read below. Under the default READ COMMITTED each statement sees
    // its own snapshot, so a retention purge committed between two reads could leave the answer
    // read and its age inputs gone. REPEATABLE READ makes every statement here see the database
    // as of the first one. Set before any query, as Postgres requires; nothing here can conflict
    // (reads and one audit insert).
    await client.query('set transaction isolation level repeatable read');
    const ticket = await client.query<{
      review_id: string;
      conversation_id: string | null;
      account_id: string;
      metadata: Record<string, unknown> | null;
    }>(
      `select review_id, conversation_id, account_id, metadata
       from pilot.shadow_human_review_queue
       where review_id = $1 and organization_id = $2`,
      [input.reviewId, input.organizationId],
    );
    const row = ticket.rows[0];
    if (!row) return null;

    const namedMessageId = row.metadata?.assistantMessageId;
    if (!row.conversation_id || typeof namedMessageId !== 'string' || !UUID_SHAPE.test(namedMessageId)) {
      return { recorded: false, reason: 'no_message_on_ticket' };
    }

    const assistant = await client.query<{
      message_id: string;
      content: string;
      response_state: ShadowStoredResponseState | null;
      created_at: Date;
    }>(
      `select message_id, content, response_state, created_at
       from pilot.shadow_chat_messages
       where message_id = $1
         and conversation_id = $2
         and organization_id = $3
         and role = 'assistant'`,
      [namedMessageId, row.conversation_id, input.organizationId],
    );
    const assistantRow = assistant.rows[0];
    if (!assistantRow) {
      return { recorded: false, reason: 'messages_not_found' };
    }

    // The question that drew this answer: appendConversationExchange writes
    // the pair in one statement with the user row one microsecond earlier;
    // the async path appends the user message first. Either way it is the
    // latest 'user' row at or before the answer, and only that one.
    //
    // THE CUTOFF IS COMPARED IN SQL, against the assistant row's own
    // created_at, never against the value node-postgres handed back: a JS
    // Date keeps milliseconds and drops microseconds (db.ts keeps only DATE
    // as text), so a round-tripped cutoff is up to 999µs EARLY and the paired
    // user row, one microsecond before the answer, falls outside it in all
    // but ~0.2% of exchanges -- the previous question would have been shown
    // as if it drew this answer (found in review before this shipped).
    const user = await client.query<{ message_id: string; content: string; created_at: Date }>(
      `select u.message_id, u.content, u.created_at
       from pilot.shadow_chat_messages u
       where u.conversation_id = $1
         and u.organization_id = $2
         and u.role = 'user'
         and u.created_at <= (
           select a.created_at
           from pilot.shadow_chat_messages a
           where a.message_id = $3
             and a.conversation_id = $1
             and a.organization_id = $2
         )
       order by u.created_at desc
       limit 1`,
      [row.conversation_id, input.organizationId, assistantRow.message_id],
    );
    const userRow = user.rows[0] ?? null;

    // Who asked: the account's role, and whether the athlete record behind
    // it says under 18. No name here: the ticket's row in the list already
    // carries the recorded name (listHumanReviews, reviewPersonColumnsSql).
    // A missing date of birth is reported as missing, not read as adult
    // (wallDisplay.ts isMinor: unknown age is treated as a minor). The age is
    // the age WHEN THE QUESTION WAS SENT, not at the time of reading: a
    // 17-year-old's words read after their birthday are still a minor's, and
    // a background answer stored after the birthday answers a minor's
    // question (reviewTicketWordsInstant). With no question row, the start
    // of the ticket's conversation (no question in it is older), read in the
    // ticket's own conversation and organization; with that row gone, under 18.
    // Then the earlier of that and the start of the background job the ticket
    // names (a second question stored while the job was pending is later than
    // the question that queued it), or the conversation's start when the job's
    // row is gone; then a minute earlier (reviewTicketWordsInstant).
    const subject = await client.query<{ role: string; dob: string | null }>(
      `select a.role, to_char(ath.dob, 'YYYY-MM-DD') as dob
       from pilot.accounts a
       left join pilot.athletes ath
         on ath.organization_id = a.organization_id
        and ath.athlete_id = a.athlete_id
       where a.account_id = $1 and a.organization_id = $2`,
      [row.account_id, input.organizationId],
    );
    const subjectRow = subject.rows[0];
    const namesJob = namesBackgroundJob(row.metadata);
    let jobAt: Date | null = null;
    if (namesJob) {
      const job = await client.query<{ created_at: Date }>(
        `select created_at from pilot.shadow_jobs
         where job_id = $1 and organization_id = $2 and account_id = $3`,
        [row.metadata?.jobId, input.organizationId, row.account_id],
      );
      jobAt = job.rows[0]?.created_at ?? null;
    }
    // Read last, always: the conversation's row is the check that nothing read above vanished
    // (its messages cascade with it). Missing: no instant, under 18 (reviewTicketWordsInstant
    // step 0).
    const conversation = await client.query<{ created_at: Date }>(
      `select created_at from pilot.shadow_chat_sessions
       where conversation_id = $1 and organization_id = $2`,
      [row.conversation_id, input.organizationId],
    );
    const conversationAt = conversation.rows[0]?.created_at ?? null;
    // The same rule as the list; the answer is stored here, so the ticket's own time is not used.
    const wordsAt = reviewTicketWordsInstant(
      userRow?.created_at ?? null, assistantRow.created_at, conversationAt, assistantRow.created_at, jobAt, namesJob,
    );
    const ageBand: ShadowReviewSubjectAgeBand = subjectRow?.dob
      ? subjectAgeBandAt(subjectRow.dob, wordsAt)
      : 'age_not_on_record';

    await writePilotAuditEvent({
      event_type: 'shadow_review_exchange_read',
      actor_account_id: input.reader.accountId,
      actor_role: input.reader.role,
      organization_id: input.organizationId,
      entity_type: 'shadow_human_review',
      entity_id: row.review_id,
      details: {
        subjectAccountId: row.account_id,
        subjectAgeBand: ageBand,
        conversationId: row.conversation_id,
        assistantMessageId: assistantRow.message_id,
        userMessageId: userRow?.message_id ?? null,
      },
      shadow_mirror: false,
    }, client);

    return {
      recorded: true,
      subject: { role: subjectRow?.role ?? null, ageBand },
      userMessage: userRow
        ? { messageId: userRow.message_id, content: userRow.content, createdAt: userRow.created_at.toISOString() }
        : null,
      assistantMessage: {
        messageId: assistantRow.message_id,
        content: assistantRow.content,
        createdAt: assistantRow.created_at.toISOString(),
        responseState: assistantRow.response_state,
      },
    };
  });
}

export async function updateHumanReview(input: {
  organizationId: string;
  reviewId: string;
  reviewerId: string;
  status: Exclude<ShadowReviewStatus, 'open'>;
}): Promise<boolean> {
  const rows = await query<{ review_id: string }>(
    `update pilot.shadow_human_review_queue
     set status = $1,
         reviewed_by = $2,
         reviewed_at = case when $1 in ('resolved', 'dismissed') then now() else reviewed_at end
     where review_id = $3 and organization_id = $4
     returning review_id`,
    [input.status, input.reviewerId, input.reviewId, input.organizationId],
  );
  return Boolean(rows[0]);
}
