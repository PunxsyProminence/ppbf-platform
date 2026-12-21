// shadowHeavyBag.ts — Heavy Bag Session Handler
// Executes deep reasoning sessions using the best available model via The Corner.
// Supports both synchronous (inline response) and asynchronous (job queue) execution.

import type { PilotRole } from './contracts';
import type { ShadowUserProfileRow } from './shadowUserProfile';
import type { ShadowContextOutput } from './shadowContextBuilder';
import type { ShadowClassification } from './shadowClassifier';
import { buildAzureAiChatCompletionsUrl, getAzureAiRuntimeConfig } from './azureAiRuntime';
import { routeRequest, type ShadowSessionType, type RoutingDecision } from './shadowRouter';
import { enqueueJob, SHADOW_CONTEXT_CONTRACT_VERSION } from './shadowJobQueue';
import type { ProfileTierResult } from './shadowProfiling';
import { budgetConversationHistory } from './shadowConversationHistory';

// Provider timeout is per-model and lives on the routing decision
// (MODEL_REGISTRY[...].timeoutMs in shadowRouter.ts), because the deployments
// differ by more than 3x in measured latency. A single shared constant here was
// previously 15s -- shorter than every available deployment's real response
// time, so Heavy Bag could not return a generated answer at all.

// ─── Types ────────────────────────────────────────────────────────────────────

export interface HeavyBagEvidenceSnapshot {
  bundleId: string | null;
  availability: 'available' | 'unavailable';
  allowedEvidenceIds: string[];
  // Public citation metadata for every allowed evidence id, captured at
  // enqueue time. At completion the processor intersects the ids the model
  // actually cited with allowedEvidenceIds and renders receipts from this
  // catalog -- the background path must never re-query evidence under an
  // identity the user did not have when they asked.
  citationCatalog: Array<{
    evidenceId: string;
    token: string;
    sourceTitle: string;
    documentName: string;
    // Quality fields for shadowEvidenceTier.ts's rule, captured at enqueue
    // time same as everything else here -- never re-queried at completion.
    // Null when the source chunk's metadata does not carry evidence_class/
    // boxing_specificity (see ShadowLibrarySearchResult's own comment).
    authorityTier: number;
    evidenceClass: string | null;
    boxingSpecificity: string | null;
    // Who the study was done on and a curator's applicability call (shadowStudyPopulation.ts, D24: a label).
    // Absent on a job queued before these existed.
    studyPopulation?: string;
    populationApplicability?: string;
  }>;
}

export interface HeavyBagInput {
  message: string;
  userId: string;
  organizationId: string;
  role: PilotRole;
  userProfile: ShadowUserProfileRow;
  tierResult: ProfileTierResult;
  contextOutput: ShadowContextOutput;
  classification: ShadowClassification;
  sessionType: ShadowSessionType;
  athleteId?: string;
  systemPromptBase: string;
  conversationHistory?: Array<{ role: 'user' | 'assistant'; content: string }>;
  // Set by the chat route when a background Heavy Bag answer must persist
  // into a conversation at completion. Absent for queue-only modes (scout
  // reports, board summaries), whose results live in job output.
  conversationId?: string;
  evidenceSnapshot?: HeavyBagEvidenceSnapshot;
}

export interface HeavyBagResult {
  mode: 'sync' | 'async';
  // Sync: full response inline
  response?: string;
  // Async: job ID for polling
  jobId?: string;
  routing: RoutingDecision;
  sessionType: ShadowSessionType;
}

// ─── Sync Execution ───────────────────────────────────────────────────────────

/**
 * Execute a Heavy Bag Session synchronously.
 * Used when the user is waiting for a response (< 15s acceptable wait).
 */
export async function executeHeavyBagSync(
  input: HeavyBagInput,
  azureEndpoint: string,
  azureApiKey: string,
): Promise<HeavyBagResult> {
  const routing = routeRequest(input.sessionType, input.role, input.classification.complexity);

  const systemPrompt = buildHeavyBagSystemPrompt(input, routing);

  // Heavy Bag picks its deployment per request, so the routed model overrides
  // AZURE_AI_DEPLOYMENT_NAME. Everything else -- endpoint normalization and the
  // api-version default -- comes from the shared runtime helpers, so this call
  // site cannot drift from the chat route and the job processor.
  const runtime = getAzureAiRuntimeConfig({
    ...process.env,
    AZURE_AI_ENDPOINT: azureEndpoint,
    AZURE_AI_KEY: azureApiKey,
    AZURE_AI_DEPLOYMENT_NAME: routing.model.deploymentName,
  });

  if (!runtime.config) {
    throw new Error(`Heavy Bag has no usable Azure AI configuration: ${runtime.missing.join(', ')}`);
  }

  const url = buildAzureAiChatCompletionsUrl(runtime.config);

  const apiResponse = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'api-key': azureApiKey,
    },
    body: JSON.stringify({
      messages: [
        { role: 'system', content: systemPrompt },
        ...budgetConversationHistory(input.conversationHistory ?? []).map((message) => ({
          role: message.role,
          content: message.content,
        })),
        { role: 'user', content: input.message },
      ],
      // Reasoning deployments reject any non-default temperature outright:
      //   HTTP 400 "Unsupported value: 'temperature' does not support 0.5 with
      //   this model. Only the default (1) value is supported." (measured
      //   0.5s, gpt-5.6-sol, 2026-07-30)
      // The catch in the chat route turns that into DEGRADED_RESPONSE, so
      // Heavy Bag failed instantly on every request -- independent of the
      // provider-timeout defect that used to mask it. The quick-round path
      // never sent temperature, which is why it worked and this didn't.
      ...(routing.model.isReasoningModel ? {} : { temperature: routing.temperature }),
      max_completion_tokens: routing.maxTokens,
    }),
    signal: AbortSignal.timeout(routing.model.timeoutMs),
  });

  if (!apiResponse.ok) {
    throw new Error(`Heavy Bag API request failed with status ${apiResponse.status}`);
  }

  const data = await apiResponse.json() as {
    choices?: Array<{ message?: { content?: unknown } }>;
  };
  const response = typeof data.choices?.[0]?.message?.content === 'string'
    ? data.choices[0].message.content.trim()
    : '';

  return {
    mode: 'sync',
    response,
    routing,
    sessionType: input.sessionType,
  };
}

/**
 * The job row's byte cap: MAX_JOB_PAYLOAD_BYTES in shadowJobQueue.ts, which
 * enqueueJob enforces on the UTF-8 JSON (a test pins the two equal). The
 * inline budget counts characters, so in a script of three-byte characters the
 * full budget can overflow the row; the route has stored the question by then,
 * so an overflow would leave it unanswered.
 */
export const HEAVY_BAG_JOB_PAYLOAD_BYTES = 100_000;

/**
 * The inline path's turns (budgetConversationHistory), or, only when they
 * would not fit in the job row beside the rest of the payload, the newest
 * whole turns that do: a shorter history rather than a lost question.
 */
function historyThatFits(
  payload: Record<string, unknown>,
  history: Array<{ role: 'user' | 'assistant'; content: string }>,
): Array<{ role: 'user' | 'assistant'; content: string }> {
  const inline = budgetConversationHistory(history);
  // All of it first; then drop the oldest whole turn (a question and its
  // answer) at a time, so a shorter history never starts on an orphan answer.
  for (let start = 0; start < inline.length; start += 1) {
    if (start > 0 && inline[start].role !== 'user') continue;
    const turns = inline.slice(start);
    const bytes = Buffer.byteLength(JSON.stringify({ ...payload, conversationHistory: turns }), 'utf8');
    if (bytes <= HEAVY_BAG_JOB_PAYLOAD_BYTES) return turns;
  }
  return [];
}

/**
 * Execute a Heavy Bag Session asynchronously.
 * Used for scout reports, board summaries, library updates — long-running tasks.
 * Returns a jobId immediately; client polls /api/pilot/shadow/jobs/[jobId] for result.
 */
export async function executeHeavyBagAsync(input: HeavyBagInput): Promise<HeavyBagResult> {
  const routing = routeRequest(input.sessionType, input.role, input.classification.complexity);

  const inputPayload: Record<string, unknown> = {
      requestMode: 'chat',
      message: input.message,
      athleteId: input.athleteId,
      sessionType: input.sessionType,
      complexity: input.classification.complexity,
      topic: input.classification.topic,
      authenticatedRole: input.role,
      authorizedContext: input.contextOutput.context.slice(0, 12_000),
      // Which context rules assembled the string above. The worker refuses
      // anything it does not recognise rather than answering from it.
      contextContractVersion: SHADOW_CONTEXT_CONTRACT_VERSION,
      profileTier: input.tierResult.tier,
      ...(input.conversationId ? { conversationId: input.conversationId } : {}),
      ...(input.evidenceSnapshot
        ? {
            evidenceSnapshot: {
              bundleId: input.evidenceSnapshot.bundleId,
              availability: input.evidenceSnapshot.availability,
              allowedEvidenceIds: input.evidenceSnapshot.allowedEvidenceIds.slice(0, 24),
              citationCatalog: input.evidenceSnapshot.citationCatalog.slice(0, 24),
            },
          }
        : {}),
  };
  // SHADOW-1 17E-F2: the turns the inline path sends for this question
  // (route.ts loads them for the asker from this conversation; the synchronous
  // path above budgets them the same way), so the background answer keeps the
  // conversation. Only a conversation-bound Heavy Bag carries them; queue-only
  // modes do not. They go when the row goes.
  if (input.sessionType === 'heavy_bag' && input.conversationId) {
    inputPayload.conversationHistory = historyThatFits(inputPayload, input.conversationHistory ?? []);
  }

  const jobId = await enqueueJob({
    jobType: sessionTypeToJobType(input.sessionType),
    organizationId: input.organizationId,
    accountId: input.userId,
    subjectId: input.athleteId ?? null,
    role: input.role,
    inputPayload,
    priority: priorityForSessionType(input.sessionType),
  });

  return {
    mode: 'async',
    jobId,
    routing,
    sessionType: input.sessionType,
  };
}

/**
 * Decide whether to run sync or async based on session type + profile tier.
 * Interactive Heavy Bag remains synchronous until a secure scheduled worker
 * is configured. Dedicated board/scout producers may still enqueue jobs once
 * that worker is enabled.
 */
export function shouldRunAsync(
  sessionType: ShadowSessionType,
  profileTier: string,
): boolean {
  // Always async for background tasks
  if (sessionType === 'scout_report' || sessionType === 'board_summary') return true;

  // Never strand an interactive Heavy Bag request in an unserviced queue.
  if (sessionType === 'heavy_bag') return false;

  void profileTier;
  return false;
}

// ─── Prompt Builders ──────────────────────────────────────────────────────────

function buildHeavyBagSystemPrompt(
  input: HeavyBagInput,
  routing: RoutingDecision,
): string {
  const sections: string[] = [input.systemPromptBase];

  // Depth instruction based on routing
  if (routing.systemPromptDepth === 'research') {
    sections.push(`
## Heavy Bag Session Instructions
You are in a **Heavy Bag Session** — full reasoning mode.
- Think step by step before answering
- Identify patterns, exceptions, and edge cases
- Reference evidence-based practices where applicable
- Surface open questions and research gaps
- Be thorough, not brief — the user has explicitly requested deep analysis`);
  } else if (routing.systemPromptDepth === 'full') {
    sections.push(`
## Extended Session Instructions
You are in an **extended coaching session**.
- Provide detailed, nuanced responses
- Consider multiple angles before recommending
- Note uncertainty where it exists`);
  }

  // Context block
  if (input.contextOutput.context) {
    sections.push(`\n## Session Context\n${input.contextOutput.context}`);
  }

  // Session metadata
  sections.push(`
## Request Metadata
- Session Type: ${input.sessionType.replaceAll('_', ' ')}
- Complexity Score: ${input.classification.complexity.toFixed(2)}
- Topic: ${input.classification.topic}
- Model: ${routing.model.displayName}
- Profile Tier: ${input.tierResult.config.label}`);

  return sections.join('\n');
}

// generateScoutReport lived here: a second, fully-implemented scout producer
// (requestMode 'profile', 72h TTL) that never gained a caller -- the live
// scout path has always been the chat route's executeHeavyBagAsync branch.
// Deleted rather than kept plausible (audit 2026-07-31 finding B5); the git
// history holds the implementation if a profile-mode scout is ever wanted.

// ─── Helpers ──────────────────────────────────────────────────────────────────

function sessionTypeToJobType(
  sessionType: ShadowSessionType,
): import('./shadowJobQueue').JobType {
  // recovery_round deliberately has no queue mapping. It used to map to
  // 'learning_loop', a job type with no executor arm -- a row enqueued that
  // way passed every write-side check and died as 'Unknown job type' only
  // AFTER a claim was burned on it. Chat refuses the session type upstream
  // today; if a future producer reaches this, it must fail at enqueue time
  // with an honest code, not post-claim (audit 2026-07-31 finding B4).
  if (sessionType === 'recovery_round') {
    throw new Error('SHADOW_SESSION_TYPE_NOT_QUEUEABLE');
  }
  const map: Record<Exclude<ShadowSessionType, 'recovery_round'>, import('./shadowJobQueue').JobType> = {
    heavy_bag: 'heavy_bag_session',
    scout_report: 'scout_report',
    board_summary: 'board_summary',
    film_study: 'film_study',
    quick_round: 'heavy_bag_session',
  };
  return map[sessionType] ?? 'heavy_bag_session';
}

function priorityForSessionType(sessionType: ShadowSessionType): number {
  const priorities: Record<ShadowSessionType, number> = {
    heavy_bag: 1,      // User is waiting — high priority
    scout_report: 2,
    board_summary: 3,
    film_study: 2,
    recovery_round: 4,
    quick_round: 1,
  };
  return priorities[sessionType] ?? 3;
}
