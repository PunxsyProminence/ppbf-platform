// POST /api/pilot/shadow/chat endpoint
// Core chat interface for SHADOW with doctrine enforcement, tier-aware routing, and audit logging
// Implements dual-mode architecture: Quick Round (fast/sync) vs Heavy Bag (deep/async)

import { NextRequest, NextResponse } from 'next/server';
import { query, sanitizedSqlState } from '@/src/server/pilot/db';
import { getOperatingOrganizationProfileOrNull } from '@/src/server/pilot/organizationProfileStore';
import { isUuid, requirePrincipal, jsonError } from '@/src/server/pilot/http';
import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { fileUnansweredShadowQuestion, mayFileUnansweredQuestion } from '@/src/server/pilot/shadowResearchFiling';
import {
  detectShadowDisclosure,
  fileShadowDisclosureEscalation,
  isCriticalShadowDisclosure,
  isEmergencyReturn,
  markShadowDisclosure,
  SHADOW_DISCLOSURE_CLASSIFICATION,
} from '@/src/server/pilot/shadowDisclosure';
import type { PilotRole } from '@/src/server/pilot/contracts';
import {
  validateShadowResponse,
  retrieveShadowContext,
  composeShadowSystemPrompt,
} from '@/src/server/pilot/shadowChat';
import { validateShadowRequestInEveryForm } from '@/src/server/pilot/shadowRequestForms';
import { buildAzureAiChatCompletionsUrl, getAzureAiRuntimeConfig } from '@/src/server/pilot/azureAiRuntime';
import { assertShadowRuntimeReadiness } from '@/src/server/pilot/shadowReadiness';
import { isPlatformLibraryOrganization } from '@/src/server/pilot/platformLibraryScope';
import {
  getOrCreateShadowUserProfile,
  updateShadowUserProfile,
} from '@/src/server/pilot/shadowUserProfile';
import { classifyRequest, type ShadowTier } from '@/src/server/pilot/shadowClassifier';
import { buildShadowContext } from '@/src/server/pilot/shadowContextBuilder';
import { personalizationAllowed } from '@/src/server/pilot/shadowPersonalizationGate';
import { describeDeployment, sessionTypeToTier, tierToSessionType } from '@/src/server/pilot/shadowRouter';
import { classifyProfileTier, buildPersonalizationPrompt } from '@/src/server/pilot/shadowProfiling';
import { executeHeavyBagAsync, executeHeavyBagSync } from '@/src/server/pilot/shadowHeavyBag';
import { isShadowWorkerEnabled } from '@/src/server/pilot/shadowJobWorker';
import { resolveHandoff } from '@/src/server/pilot/shadowHandoff';
import {
  evaluateShadowUnlockState,
  buildShadowUnlockHints,
  type ShadowUnlockState,
  type ShadowUnlockHint,
} from '@/src/server/pilot/shadowUnlocks';
import {
  alsoCitedTiers,
  deriveEvidenceTier,
  gradeableEvidence,
  selectStrongestEvidence,
  type ShadowEvidenceTier,
} from '@/src/server/pilot/shadowEvidenceTier';
import {
  appendConversationExchange,
  appendUserMessage,
  assertConversationAccess,
  loadConversationMessages,
  queueHumanReview,
  resolveConversation,
  storeExchangeInTime,
} from '@/src/server/pilot/shadowConversations';
import {
  consumeShadowReviewSlot,
  enforceShadowRateLimit,
  refundShadowRateLimit,
  resolveShadowRateLimit,
  shadowRateLimitMessage,
  ShadowRateLimitExceeded,
  type ShadowRateLimitReceipt,
  type ShadowReviewEvent,
} from '@/src/server/pilot/shadowRateLimit';
import { getShadowChatCapabilities } from '@/src/server/pilot/shadowChatCapabilities';
import {
  BOARD_SUMMARY_ROLES as BOARD_SUMMARY_ROLE_LIST,
  MANUAL_OVERRIDE_ROLES as MANUAL_OVERRIDE_ROLE_LIST,
} from '@/src/server/pilot/shadowRoleSets';
import {
  PLATFORM_SCOPE_UNAVAILABLE_CONTEXT,
  formatPlatformRollup,
  getPlatformRollup,
  mentionsCrossOrganizationScope,
  platformRollupEvidenceIds,
} from '@/src/server/pilot/omegaPlatformContext';
import { budgetConversationHistory } from '@/src/server/pilot/shadowConversationHistory';
import {
  citedEvidenceQuality,
  hasRetrievableLibraryEvidence,
  publicEvidenceCitations,
  retrieveShadowEvidenceBundle,
  unavailableShadowEvidenceBundle,
  degradedShadowEvidenceBundle,
  type ShadowEvidenceCitation,
} from '@/src/server/pilot/shadowEvidence';
import { indicatesInsufficientContext } from '@/src/server/pilot/shadowNoAnswer';
import {
  SHADOW_MESSAGE_TOO_LONG_RESPONSE,
  isShadowMessageTooLong,
} from '@/src/shared/shadowChatLimits';

export interface ShadowChatRequest {
  message: string;
  conversationId?: string;
  athleteId?: string;
  context?: string;
  organizationId?: string; // Ignored: organization scope is always resolved from the authenticated session
  tier?: ShadowTier; // Optional manual tier override (coaches/admins only)
  sessionType?: string; // Optional: 'film_study' | 'scout_report' | 'board_summary'
  preferAsync?: boolean; // Client can request async for heavy sessions
}

export type ShadowResponseState = 'ok' | 'filtered' | 'degraded' | 'queued';

export interface ShadowChatResponse {
  success: boolean;
  state: ShadowResponseState;
  response: string;
  messageId: string;
  conversationId?: string;
  createdAt: string;
  filtered: boolean;
  requiresHumanReview: boolean;
  highRiskTopic?: string;
  tier?: ShadowTier; // Which tier was used for this response
  complexity?: number; // Complexity score (0–1) for debugging
  sessionType?: string; // The Corner routing decision
  profileTier?: string; // Bronze/Silver/Gold
  modelUsed?: string; // Which model handled this request
  async?: boolean; // True if response is async (jobId instead of response)
  jobId?: string; // Present when async=true — poll /api/pilot/shadow/jobs/[jobId]
  citations?: ShadowEvidenceCitation[];
  evidenceTier: ShadowEvidenceTier;
  handoff?: string;
  unlockHints?: ShadowUnlockHint[];
  error?: string;
}

// Fallback responses for critical topics
const FALLBACK_RESPONSES: Record<string, string> = {
  concussion: 'For concussion concerns, contact your medical team immediately. SHADOW can help you understand concussion recovery protocols and organizational best practices.',
  weight_cutting: 'Rapid weight loss carries significant health risks. Consult with your medical team and sports nutritionist. SHADOW can provide information on safe weight management practices.',
  return_to_play: 'Return-to-play decisions require medical professional evaluation. SHADOW can help you understand RTP protocols and evidence-based recovery frameworks.',
  medical_clearance: 'Medical clearance decisions are made by qualified medical professionals. SHADOW can help you understand what clearance evaluations typically include.',
};

// The summary on a REQUEST-RISK review row for a request that was not
// withheld: the classifier marked it high-risk. The same sentence is used
// however the request then went (answered, queued, turned away), so it says
// only that. Shown only on the admin human-review page; never to an athlete,
// a parent or a coach. (A request that is WITHHELD keeps its own, older
// summary.)
const HIGH_RISK_REQUEST_REVIEW_SUMMARY =
  'A high-risk SHADOW chat request was flagged for human review.';
const WITHHELD_REQUEST_REVIEW_SUMMARY =
  'A SHADOW chat request was withheld by the pre-generation safety boundary.';

// Handoff banner text lives in shadowHandoff.ts so the background job
// processor resolves the identical banner this route resolves.

/**
 * Provider timeout for the Quick Round path. This was a flat 15s, which no
 * available deployment could meet: timed on 2026-07-29 against a representative
 * SHADOW prompt, gpt-5-mini took 58.0s and gpt-5.6-luna 33.3s (full figures in
 * shadowRouter.ts). Production logged the consequence as
 * `Azure AI request failed { reason: 'timeout' }`.
 *
 * Reasoning-token spend varies per prompt, so this is deliberately generous
 * rather than fitted to the measurement, and configurable so it can be retuned
 * without a deploy. The ceiling sits below the Azure Container Apps ingress
 * request limit (240s) -- past that the platform cuts the request off and a
 * larger value here would be a lie.
 */
const DEFAULT_PROVIDER_TIMEOUT_MS = 120_000;
const PROVIDER_TIMEOUT_FLOOR_MS = 5_000;
const PROVIDER_TIMEOUT_CEILING_MS = 230_000;

/**
 * Backstop for the Heavy Bag path only. The real per-model limit is
 * MODEL_REGISTRY[...].timeoutMs, applied as an AbortSignal inside
 * executeHeavyBagSync; this outer race only catches a promise that never
 * settles at all, so it sits at the ceiling rather than competing with it.
 */
const PROVIDER_TIMEOUT_BACKSTOP_MS = PROVIDER_TIMEOUT_CEILING_MS;

export function resolveShadowProviderTimeoutMs(
  rawValue: string | undefined = process.env.PPBF_SHADOW_PROVIDER_TIMEOUT_MS,
): number {
  if (rawValue === undefined || rawValue.trim() === '') return DEFAULT_PROVIDER_TIMEOUT_MS;
  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed)) return DEFAULT_PROVIDER_TIMEOUT_MS;
  return Math.max(PROVIDER_TIMEOUT_FLOOR_MS, Math.min(PROVIDER_TIMEOUT_CEILING_MS, Math.trunc(parsed)));
}

const DEGRADED_RESPONSE = 'SHADOW is temporarily unavailable. No generated guidance was returned. Please try again later or contact your organization for support.';
/**
 * Shown when the Library holds no retrievable evidence for anyone.
 *
 * This replaced a string reading '⚠️ CRITICAL LOG ERROR: Source parameters
 * unavailable. AI hallucination blocker active. Generating missing parameter
 * request trace string for Head Coach Jason.' Three things were wrong with it:
 * it read as a crash rather than a decision, it leaked internal machinery to a
 * coach who can act on none of it, and it named PPBF's head coach to every
 * asker in every gym on the platform.
 *
 * It now fires only for the misconfiguration case -- see the answer path below,
 * where a question that merely matched nothing gets a labelled answer instead.
 * That is why this copy can afford to name an operator action: by the time
 * anyone reads it, the operator is the only person who can help.
 *
 * Not to an athlete or a parent: they can do nothing with a setup step, and the
 * question may have been about being in danger.
 */
const EMPTY_LIBRARY_SENTENCE = 'No verified evidence is loaded in the Library yet, so SHADOW will not answer from guesswork.';

function emptyLibraryResponse(role: PilotRole): string {
  // The last sentence of the SafeSport box on the athlete home's "Ask SHADOW" tab (askShadowWords.ts); a test keeps the two the same.
  if (role === 'athlete') return `${EMPTY_LIBRARY_SENTENCE} Tell a coach or a trusted adult in person about anything urgent or unsafe.`;
  if (role === 'parent') return EMPTY_LIBRARY_SENTENCE;
  return `${EMPTY_LIBRARY_SENTENCE} This is a platform setup step, not something you did — ask an administrator to load and approve the evidence baseline.`;
}

/**
 * A reasoning deployment spends completion budget on reasoning tokens before it
 * emits a single visible character, and Azure counts both against
 * max_completion_tokens. Measured against the configured gpt-5-mini deployment on
 * real SHADOW prompts:
 *
 *   budget 1024 -- finish_reason "length", reasoning_tokens 1024, NO content, on
 *                  three attempts out of three. Empty content is read as failure
 *                  here, so every turn answered with DEGRADED_RESPONSE. That is
 *                  every role, not one tier: SHADOW chat could not answer at all.
 *   budget 2048 -- delivered sometimes, truncated mid-sentence at others.
 *   budget 8192 -- delivered 3/3, spending 964 / 1682 / 2054 completion tokens.
 *
 * The default is therefore twice the observed peak, so an unusually long answer
 * finishes rather than truncating, and the ceiling leaves room for a longer prompt
 * or a heavier-reasoning deployment without a code change. Nothing is charged for
 * headroom -- billing follows tokens actually produced, not the budget. The floor
 * stays low for a non-reasoning deployment, where it is purely a cost control.
 */
const DEFAULT_MAX_COMPLETION_TOKENS = 4_096;
const MAX_COMPLETION_TOKENS_CEILING = 8_192;

export function resolveShadowMaxCompletionTokens(
  rawValue: string | undefined = process.env.PPBF_SHADOW_MAX_COMPLETION_TOKENS,
): number {
  if (rawValue === undefined || rawValue.trim() === '') return DEFAULT_MAX_COMPLETION_TOKENS;
  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed)) return DEFAULT_MAX_COMPLETION_TOKENS;
  return Math.max(256, Math.min(MAX_COMPLETION_TOKENS_CEILING, Math.trunc(parsed)));
}

async function withProviderTimeout<T>(operation: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('provider_timeout')), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function callAzureOpenAI(
  systemPrompt: string,
  userMessage: string,
  conversationHistory: Array<{ role: 'user' | 'assistant'; content: string }> = [],
): Promise<{ response: string; success: boolean; deploymentName?: string }> {
  try {
    const runtime = getAzureAiRuntimeConfig();
    if (!runtime.ok || !runtime.config) {
      console.error('Azure AI runtime is not configured');
      return { response: '', success: false };
    }

    const url = buildAzureAiChatCompletionsUrl(runtime.config);

    const azureResponse = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'api-key': runtime.config.apiKey,
      },
      body: JSON.stringify({
        messages: [
          { role: 'system', content: systemPrompt },
          ...budgetConversationHistory(conversationHistory).map((message) => ({
            role: message.role,
            content: message.content,
          })),
          { role: 'user', content: userMessage },
        ],
        max_completion_tokens: resolveShadowMaxCompletionTokens(),
      }),
      signal: AbortSignal.timeout(resolveShadowProviderTimeoutMs()),
    });

    if (!azureResponse.ok) {
      console.error('Azure AI request failed', { status: azureResponse.status });
      return { response: '', success: false };
    }

    const data = await azureResponse.json() as {
      choices?: Array<{ message?: { content?: unknown }; finish_reason?: string }>;
      usage?: {
        completion_tokens?: number;
        completion_tokens_details?: { reasoning_tokens?: number };
      };
    };
    const response = typeof data.choices?.[0]?.message?.content === 'string'
      ? data.choices[0].message.content.trim()
      : '';
    // An HTTP 200 carrying no content is the failure mode a reasoning deployment
    // produces when it exhausts max_completion_tokens on reasoning. Without this
    // it logged nothing at all -- the turn simply came back degraded, which reads
    // as a provider outage and took a live probe to identify.
    if (!response) {
      console.error('Azure AI returned no content', {
        finishReason: data.choices?.[0]?.finish_reason,
        completionTokens: data.usage?.completion_tokens,
        reasoningTokens: data.usage?.completion_tokens_details?.reasoning_tokens,
        budget: resolveShadowMaxCompletionTokens(),
      });
    }
    return { response, success: response.length > 0, deploymentName: runtime.config.deploymentName };
  } catch (error) {
    const reason = error instanceof Error && (
      error.name === 'TimeoutError'
      || error.name === 'AbortError'
      || error.message === 'provider_timeout'
    )
      ? 'timeout'
      : 'request_failed';
    console.error('Azure AI request failed', { reason });
    return { response: '', success: false };
  }
}

interface LlmRouteResult {
  llmResponse: string;
  resolvedAsync: boolean;
  asyncJobId?: string;
  state: ShadowResponseState;
  // Display name of the deployment that actually produced llmResponse --
  // reported from the call site, not re-derived from the router, because the
  // quick path's deployment is env-configured (AZURE_AI_DEPLOYMENT_NAME) and
  // can legitimately differ from the router's theoretical pick. Absent when
  // no model answered (filtered fallbacks, degraded turns).
  modelUsed?: string;
}

interface LlmRouteContext {
  sessionType: import('@/src/server/pilot/shadowRouter').ShadowSessionType;
  effectiveTier: import('@/src/server/pilot/shadowClassifier').ShadowTier;
  highRiskClassification: string | undefined;
  userProfile: import('@/src/server/pilot/shadowUserProfile').ShadowUserProfileRow;
  tierResult: import('@/src/server/pilot/shadowProfiling').ProfileTierResult;
  contextOutput: import('@/src/server/pilot/shadowContextBuilder').ShadowContextOutput;
  classification: import('@/src/server/pilot/shadowClassifier').ShadowClassification;
  message: string;
  userId: string;
  organizationId: string;
  userRole: string;
  athleteId: string | undefined;
  unlockState: ShadowUnlockState | null;
  conversationHistory: Array<{ role: 'user' | 'assistant'; content: string }>;
}

async function routeLlmCall(ctx: LlmRouteContext): Promise<LlmRouteResult> {
  const { sessionType, highRiskClassification,
    userProfile, tierResult, contextOutput, classification,
    message, userId, organizationId, userRole, athleteId, unlockState,
    conversationHistory } = ctx;
  // Length budget and audience register are composed per request: the quick
  // tiers get a ~150-word budget (the base prompt has none, and every
  // deployment measured 14-17k characters per answer without one), and the
  // register follows the authenticated role -- athletes are assumed minors, so
  // their register keeps the language clean and holds an ~8th-grade reading level.
  const gym = await getOperatingOrganizationProfileOrNull();
  const trustBoundaryPrompt = `${composeShadowSystemPrompt({ role: userRole, sessionType, gym })}

## EVIDENCE BOUNDARY
Only describe a claim as supported, proven, or evidence-based when verified evidence for that claim is present in the authorized request context. Never invent citations, case counts, confidence values, or outcomes. When verified evidence is absent, label the claim RESEARCH NEEDED.`;
  if (highRiskClassification && highRiskClassification in FALLBACK_RESPONSES) {
    return {
      llmResponse: FALLBACK_RESPONSES[highRiskClassification],
      resolvedAsync: false,
      state: 'filtered',
    };
  }

  // Both personalization paths -- this prompt fragment and the request context
  // spliced in below -- now read ONE decision. They did not: this fragment was
  // gated and `contextOutput.context` was not, so locking the feature stopped
  // half of it while the user's inferred style and remembered facts kept
  // flowing into the same prompt.
  const personalization = personalizationAllowed(unlockState)
    ? buildPersonalizationPrompt(userProfile, tierResult)
    : '';
  const capabilityAuthorizedPrompt = `${trustBoundaryPrompt}${personalization}`;

  const prompt = `${capabilityAuthorizedPrompt}

## AUTHORIZED REQUEST CONTEXT
${contextOutput.context}

Use only this authorized role and scope. Do not infer or disclose data outside it.`;

  // Scout reports and board summaries are queue-only modes: they produce
  // documents read from job output, never conversation turns, and their
  // prompts forbid invented citations and demand RESEARCH NEEDED labels --
  // so enqueueing them is honest today. The POST handler has already
  // refused these session types when the worker is disabled, so a job
  // enqueued here is one the worker will actually drain.
  //
  // Interactive Heavy Bag stays synchronous even when preferAsync is
  // requested: its answers persist into the conversation with citations,
  // and that persistence does not exist for background completion yet.
  // Declining is honest; answering without the receipts would not be.
  if (sessionType === 'scout_report' || sessionType === 'board_summary') {
    const heavyBagResult = await executeHeavyBagAsync({
      message,
      userId,
      organizationId,
      role: userRole as PilotRole,
      userProfile,
      tierResult,
      contextOutput,
      classification,
      sessionType,
      athleteId,
      systemPromptBase: prompt,
      conversationHistory,
    });
    return {
      llmResponse: 'Queued for background processing. The result will appear when SHADOW completes it.',
      resolvedAsync: true,
      asyncJobId: heavyBagResult.jobId,
      state: 'queued',
    };
  }

  if (sessionType === 'heavy_bag') {
    try {
      const runtime = getAzureAiRuntimeConfig();
      if (!runtime.ok || !runtime.config) {
        console.error('Heavy Bag runtime is not configured');
        return { llmResponse: DEGRADED_RESPONSE, resolvedAsync: false, state: 'degraded' };
      }

      const result = await withProviderTimeout(executeHeavyBagSync(
        { message, userId, organizationId, role: userRole as PilotRole, userProfile, tierResult,
          contextOutput, classification, sessionType: 'heavy_bag', athleteId, systemPromptBase: prompt,
          conversationHistory },
        runtime.config.endpoint,
        runtime.config.apiKey,
      ), PROVIDER_TIMEOUT_BACKSTOP_MS);
      if (!result.response?.trim()) {
        return { llmResponse: DEGRADED_RESPONSE, resolvedAsync: false, state: 'degraded' };
      }
      // executeHeavyBagSync routes internally and calls the deployment on its
      // own RoutingDecision, so its routing is the truthful record of the call.
      return {
        llmResponse: result.response,
        resolvedAsync: false,
        state: 'ok',
        modelUsed: result.routing.model.displayName,
      };
    } catch {
      return { llmResponse: DEGRADED_RESPONSE, resolvedAsync: false, state: 'degraded' };
    }
  }

  const azureResult = await callAzureOpenAI(prompt, message, conversationHistory);
  return {
    llmResponse: azureResult.success ? azureResult.response : DEGRADED_RESPONSE,
    resolvedAsync: false,
    state: azureResult.success ? 'ok' : 'degraded',
    modelUsed: azureResult.success && azureResult.deploymentName
      ? describeDeployment(azureResult.deploymentName)
      : undefined,
  };
}

export const runtime = 'nodejs';

// Sourced from shadowRoleSets.ts rather than restated here. This route
// previously kept its own literal copy of the same four roles, which is exactly
// the divergence hazard that file's header warns about: a copy that drifts is
// invisible in review.
const MANUAL_OVERRIDE_ROLES = new Set<PilotRole>(MANUAL_OVERRIDE_ROLE_LIST);
// Exempt from the Heavy Bag hourly cap. Deliberately NOT MANUAL_OVERRIDE_ROLES:
// that set includes coach, and a coach is exactly who the cap is for. Being
// able to choose Heavy Bag and being able to run it without limit are separate
// permissions, so they get separate lists.
const HEAVY_BAG_UNCAPPED_ROLES = new Set<PilotRole>([
  'organization_admin',
  'admin',
  'platform_owner',
]);
// The same authority the executor enforces, read from the one list, so the
// request boundary and executeBoardSummaryJob cannot drift apart.
const BOARD_SUMMARY_ROLES = new Set<PilotRole>(BOARD_SUMMARY_ROLE_LIST);
const SESSION_TYPE_OVERRIDES = new Set<import('@/src/server/pilot/shadowRouter').ShadowSessionType>([
  'quick_round',
  'heavy_bag',
  'film_study',
  'scout_report',
  'board_summary',
  'recovery_round',
]);

function resolveSessionType(input: {
  requestedSessionType: string | undefined;
  effectiveTier: ShadowTier;
  role: PilotRole;
}): import('@/src/server/pilot/shadowRouter').ShadowSessionType {
  const canOverride = MANUAL_OVERRIDE_ROLES.has(input.role);
  if (canOverride && input.requestedSessionType) {
    const candidate = input.requestedSessionType as import('@/src/server/pilot/shadowRouter').ShadowSessionType;
    if (SESSION_TYPE_OVERRIDES.has(candidate)) {
      return candidate;
    }
  }

  // effectiveTier already reflects any manual tier request -- classifyRequest
  // honors heavy_bag behind its role gate and quick_round for anyone -- so the
  // mapping takes no role and no override flag. (The flag's presence alone
  // used to escalate here, inverting explicit quick_round requests.)
  return tierToSessionType(input.effectiveTier);
}

// What the handler leaves for POST to do once the response is decided.
type ShadowChatExit = {
  /** Writes this request's request-risk review row, once. Never throws. */
  writeRequestRiskReview: (() => Promise<void>) | null;
  /** Hands a disclosure to shadowDisclosure.ts, which files an athlete's escalation and none for a parent's. */
  fileDisclosureEscalation: (() => Promise<unknown>) | null;
  /**
   * The same alert for a request that is STOPPED: owed since the early access
   * check, filed by POST only when fileDisclosureEscalation was never set, and
   * bounded (shadowDisclosure.ts, fileStoppedDisclosure). Kept apart from it so
   * that the handler's own access refusal, a 403 or 404, files nothing.
   */
  fileStoppedDisclosure: (() => Promise<unknown>) | null;
};

// THE REQUEST-RISK REVIEW ROW IS WRITTEN HERE, AT THE EXIT, for every path
// that did not already write it: withheld, queued, a capability refusal, "too
// many requests", an unready runtime, a degraded answer, an unexpected error.
// The handler decides whether the row is owed (authenticated, structurally
// valid, high-risk, and AUTHORIZED: by its early probe, or failing that by
// its own access checks once they pass) and hands the write over; this runs
// it before the response is returned.
//
// NOT ON A 401, 403 OR 404. The handler owes no row to a request that failed
// authorization. This is a second lock on the same door: whatever the handler
// decided, a response that says "not signed in", "not allowed" or "not found"
// leaves no safety row behind it.
export async function POST(request: NextRequest): Promise<NextResponse<ShadowChatResponse>> {
  const atExit: ShadowChatExit = { writeRequestRiskReview: null, fileDisclosureEscalation: null, fileStoppedDisclosure: null };
  const response = await handleShadowChat(request, atExit);
  if (atExit.writeRequestRiskReview && ![401, 403, 404].includes(response.status)) {
    try {
      await atExit.writeRequestRiskReview();
    } catch {
      console.error('SHADOW human-review queue write failed');
    }
  }
  // Every outcome swallowed and nothing in the response depends on it, as for
  // athleteVoice: a response difference only disclosures could produce would
  // tell whoever is beside the child that the words were caught.
  const fileDisclosure = atExit.fileDisclosureEscalation ?? atExit.fileStoppedDisclosure;
  if (fileDisclosure && ![401, 403, 404].includes(response.status)) {
    try {
      await fileDisclosure();
    } catch {
      console.error('SHADOW disclosure escalation write failed');
    }
  }
  return response;
}

// F-093, F-155: POST files nothing on a 403 or 404, which is right for a
// request that failed authorization -- and that is the only kind for which
// atExit.fileDisclosureEscalation is still null. Once it is set, the request
// was authenticated and authorized and the escalation is owed, so a 403 or 404
// that comes after (a session type this role may not run, a context check or
// conversation lookup that failed transiently, a conversation deleted
// mid-request) files it here, before the refusal. Taken off atExit so it files
// once, and swallowed as at the exit so the reply is the same with or without
// a disclosure.
async function fileOwedDisclosureEscalationNow(atExit: ShadowChatExit): Promise<void> {
  const fileDisclosure = atExit.fileDisclosureEscalation;
  atExit.fileDisclosureEscalation = null;
  if (!fileDisclosure) return;
  try {
    await fileDisclosure();
  } catch {
    console.error('SHADOW disclosure escalation write failed');
  }
}

async function handleShadowChat(
  request: NextRequest,
  atExit: ShadowChatExit,
): Promise<NextResponse<ShadowChatResponse>> {
  try {
    // Authenticate via session cookie (consistent with all other SHADOW routes)
    const principal = await requirePrincipal(request);
    requireRole(principal, ['admin', 'coach', 'athlete', 'parent', 'organization_admin', 'staff', 'volunteer', 'platform_owner']);
    const userId = principal.accountId;
    const userRole = principal.role;
    const organizationId = principal.organizationId;

    let body: ShadowChatRequest;
    try {
      const parsed = await request.json() as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('invalid_body');
      }
      body = parsed as ShadowChatRequest;
    } catch {
      return NextResponse.json(
        {
          success: false,
          state: 'filtered',
          response: 'SHADOW could not process that request.',
          messageId: `msg_${Date.now()}`,
          createdAt: new Date().toISOString(),
          filtered: true,
          requiresHumanReview: false,
          evidenceTier: 'RESEARCH_NEEDED',
          handoff: resolveHandoff({ requiresHumanReview: false, topic: undefined }),
          error: 'Request body must be valid JSON.',
        },
        { status: 400 },
      );
    }
    const {
      message: rawMessage,
      conversationId: requestedConversationId,
      athleteId,
      tier: userRequestedTier,
      sessionType: requestedSessionType,
      preferAsync = false,
    } = body;

    // Its own refusal, not the empty-question one below: telling someone who
    // pasted a long question to "Enter a question" is false, and gives them
    // nothing to act on.
    if (typeof rawMessage === 'string' && isShadowMessageTooLong(rawMessage)) {
      return NextResponse.json(
        {
          success: false,
          state: 'filtered',
          response: SHADOW_MESSAGE_TOO_LONG_RESPONSE,
          messageId: `msg_${Date.now()}`,
          createdAt: new Date().toISOString(),
          filtered: true,
          requiresHumanReview: false,
          evidenceTier: 'RESEARCH_NEEDED',
          handoff: resolveHandoff({ requiresHumanReview: false, topic: undefined }),
          error: 'Question exceeds the maximum length.',
        },
        { status: 400 },
      );
    }

    // A missing or blank question gets the empty-question reply; a bad field
    // around it gets the generic one below. Telling someone whose question
    // arrived intact to "Enter a question" names the wrong problem.
    const questionMissing = typeof rawMessage !== 'string' || rawMessage.trim().length === 0;
    if (
      questionMissing
      || (requestedConversationId !== undefined
        && !isUuid(requestedConversationId))
      || (athleteId !== undefined
        && (typeof athleteId !== 'string' || !athleteId.trim() || athleteId.length > 200))
      || (userRequestedTier !== undefined
        && userRequestedTier !== 'quick_round' && userRequestedTier !== 'heavy_bag')
      || (requestedSessionType !== undefined
        && (typeof requestedSessionType !== 'string' || !SESSION_TYPE_OVERRIDES.has(
          requestedSessionType as import('@/src/server/pilot/shadowRouter').ShadowSessionType,
        )))
      || typeof preferAsync !== 'boolean'
    ) {
      return NextResponse.json(
        {
          success: false,
          state: 'filtered',
          response: questionMissing ? 'Enter a question for SHADOW.' : 'SHADOW could not process that request.',
          messageId: `msg_${Date.now()}`,
          createdAt: new Date().toISOString(),
          filtered: true,
          requiresHumanReview: false,
          evidenceTier: 'RESEARCH_NEEDED',
          handoff: resolveHandoff({ requiresHumanReview: false, topic: undefined }),
          error: 'Request fields are invalid or exceed their allowed size.',
        },
        { status: 400 },
      );
    }
    const message = rawMessage.trim();

    // -----------------------------------------------------------------
    // WHAT KIND OF REQUEST THIS IS, DECIDED BEFORE ANYTHING CAN REFUSE IT.
    //
    // Everything in this block is a pure function of the request and the
    // authenticated role: no database, no provider. It stood further down,
    // after readiness, the chat limits and authorization, and is here now
    // because the review write below has to know it first. Nothing about
    // HOW THE REQUEST IS ANSWERED has moved: readiness, the limits, the
    // authorization gates and every refusal still run in main's order.
    // -----------------------------------------------------------------
    const canUseManualOverride = MANUAL_OVERRIDE_ROLES.has(userRole as PilotRole);
    const sanitizedTier = canUseManualOverride ? userRequestedTier : undefined;

    // Step 1: Classify request + route via The Corner
    const classification = classifyRequest(message, userRole as PilotRole, sanitizedTier);
    const sessionType = resolveSessionType({
      requestedSessionType,
      effectiveTier: classification.tier,
      role: userRole as PilotRole,
    });
    // Audit F1. Three things must agree: the model that runs (chosen from
    // sessionType), the context depth built for it, and the tier badge shown
    // to the user (both taken from the tier). An explicit sessionType override
    // moved only the first, so `{sessionType:'heavy_bag'}` with no tier ran
    // the Heavy Bag model against a Quick Round context and reported
    // "Quick Round" -- a more expensive model answering with less context than
    // it was built for, while the user was told the opposite.
    //
    // Deriving the tier back from the session type realigns all three. With no
    // override this is a no-op: ShadowTier has exactly two values and the
    // mapping round-trips, so only an honored override changes anything. Async
    // and refused session types have no tier and keep the classifier's.
    const effectiveTier = sessionTypeToTier(sessionType) ?? classification.tier;

    // Step 2: Validate request first (blocks diagnosis, clearance, prescription
    // for non-educational queries). COMPUTED HERE, HANDLED BELOW, and the order
    // is the point: a request carrying an urgent personal symptom must reach the
    // high-risk handoff even when it also fails an authorization check. A 403
    // that pre-empts "chest pain" answers the wrong question about the wrong
    // thing. The refusal below therefore defers to it.
    //
    // An athlete's disclosure (F-076), or a parent's (HF8-1 B, office review
    // only), is marked high-risk here when the
    // validator did not mark it: the admin review row becomes owed and the
    // words stay out of the research feed. A disclosure is answered: one the
    // validator withheld for a non-emergency medical reason is answered on the
    // same path (F-093), and only the emergency return stays ahead of it --
    // see markShadowDisclosure in shadowDisclosure.ts.
    const shadowDisclosure = detectShadowDisclosure(message, userRole);
    // Both forms of the message, as typed and with invisible characters removed
    // (Overwatch Q14 A on PR #2151): see shadowRequestForms.ts.
    const baseRequestValidation = validateShadowRequestInEveryForm(message, userRole, organizationId);
    const requestValidation = markShadowDisclosure(baseRequestValidation, shadowDisclosure);
    const disclosureMarked = requestValidation !== baseRequestValidation;

    // -----------------------------------------------------------------
    // THE HUMAN-REVIEW WRITES.
    //
    // Three classes of row reach the human-review queue from this route:
    //
    //   REQUEST-RISK     the classifier marked the REQUEST high-risk. One row
    //                    per request. Whether it is OWED is decided just
    //                    below, before anything can refuse the request (or,
    //                    if that early check could not confirm the caller's
    //                    access, when the handler's own check does), and
    //                    it is written once, when the request is finished --
    //                    whether the request was withheld, answered, given a fixed
    //                    fallback line, queued for the worker, refused for a
    //                    capability reason, throttled, or met by an
    //                    unready runtime (OD-2026-09-30-006, selection 5:
    //                    "Everything high-risk, as now"). On main an allowed
    //                    high-risk question that was answered left nothing.
    //   RESPONSE-SAFETY  a GENERATED answer was withheld by the response
    //                    validation, or asked for review. Its own row,
    //                    whatever the request was, written after generation.
    //                    Not skipped because the request was already flagged.
    //   OPERATIONAL      the empty-Library notice. Main's row, with main's
    //                    content, and not a safety event of either kind.
    //
    // ALL THREE ARE BOUNDED: each row takes a slot from a review bucket
    // (resolveShadowReviewBucket). Critical REQUEST reviews have one
    // allowance; every other row shares the second (OD-2026-10-01-006;
    // each is OD-2026-09-30-005's "3 per hour"). The limit is on persisting
    // the row, never on the reply.
    //   * The hour being spent suppresses THAT ROW and nothing else. What the
    //     person is told does not change. The suppressed row is written to the
    //     staff Overflow list instead, which takes no slot and notifies nobody
    //     (OD-2026-12-20-002) -- but only for a request that got through the
    //     chat and chat_daily limits (insideChatLimits, below).
    //   * EXHAUSTION AND FAILURE ARE DIFFERENT EVENTS. Only
    //     ShadowRateLimitExceeded means the hour is spent. Any other limiter
    //     error is not exhaustion, and the row is attempted without a slot.
    //   * A slot whose row was never written is given back to the exact
    //     bucket row that was charged (OD-2026-09-30-006, selection 1:
    //     "Refund on failure"). One call owns one receipt and refunds it at
    //     most once, on the one path where every attempt failed.
    //
    // writeBoundedHumanReview NEVER THROWS. It reports what happened and the
    // caller decides, because the callers differ: see where it is called.
    // -----------------------------------------------------------------
    type HumanReviewTicket = Parameters<typeof queueHumanReview>[0];
    // THE OVERFLOW LIST'S BOUND. An Overflow row takes no slot, so the review
    // allowance cannot bound it (OD-2026-09-30-005, Jason "a": "safety wins,
    // with its own bounded throttle"). The chat and chat_daily limits do, and
    // only for a request that got through them: a request-risk row is owed
    // BEFORE those limits run and is written at the exit even when they refuse
    // the request, so without this flag a throttled sender could write
    // Overflow rows without end. Set once, after both limits pass, and never
    // cleared. Before then, a row past the hour keeps the behaviour it had
    // before OD-2026-12-20-002: not written, with the log line.
    let insideChatLimits = false;
    type HumanReviewOutcome =
      | { result: 'written' }
      | { result: 'suppressed' }
      | { result: 'failed'; error: unknown };
    const writeBoundedHumanReview = async (
      event: ShadowReviewEvent,
      ticket: HumanReviewTicket,
      attempts: 1 | 2,
    ): Promise<HumanReviewOutcome> => {
      let receipt: ShadowRateLimitReceipt | null = null;
      try {
        receipt = await consumeShadowReviewSlot({ organizationId, accountId: userId, event });
      } catch (limiterError) {
        if (limiterError instanceof ShadowRateLimitExceeded) {
          // OVERFLOW (OD-2026-12-20-002, Jason: "b"). The hour being spent no longer drops the
          // row: it goes on the staff Overflow list instead. It takes no slot, so there is no
          // receipt and nothing to give back, and it notifies nobody. The outcome stays
          // 'suppressed': what the person is told, and every choice below that rests on a row
          // that someone was told about ('written': the disclosure "passed" line, failing
          // closed), is exactly as it was. If the overflow write fails, the log line stays.
          // Only inside the chat limits (insideChatLimits above).
          for (let attempt = 1; insideChatLimits && attempt <= attempts; attempt += 1) {
            try {
              await queueHumanReview({ ...ticket, reviewAllowance: 'overflow' });
              console.error('SHADOW human-review quota reached for this account; the review row went to the Overflow list');
              return { result: 'suppressed' };
            } catch {
              // The next attempt, or the log line below.
            }
          }
          console.error('SHADOW human-review quota reached for this account; the review row was not written');
          return { result: 'suppressed' };
        }
        console.error('SHADOW human-review limiter unavailable; writing the review row without a slot');
      }

      let lastError: unknown;
      for (let attempt = 1; attempt <= attempts; attempt += 1) {
        try {
          await queueHumanReview(ticket);
          return { result: 'written' };
        } catch (insertError) {
          lastError = insertError;
        }
      }
      if (receipt) {
        // The refund reports failure by returning false. Guarded all the same:
        // giving a slot back must never become the outcome of the request.
        try {
          await refundShadowRateLimit(receipt);
        } catch {
          console.error('SHADOW human-review slot refund failed');
        }
      }
      console.error('SHADOW human-review queue write failed');
      return { result: 'failed', error: lastError };
    };

    // A disclosure the Tell us box would file 'critical' (crisis, harm,
    // grooming) takes the critical review allowance (Overwatch, 2026-10-15):
    // routine rows in the hour cannot stop its row being written. The owner's
    // three an hour is unchanged.
    const reviewIsCritical = ['chest_pain', 'fainting', 'loss_of_consciousness', 'urgent_personal_symptom']
      .includes(requestValidation.classification ?? '')
      || isCriticalShadowDisclosure(shadowDisclosure);
    const reviewSeverity = reviewIsCritical ? ('critical' as const) : ('high' as const);

    // THE REQUEST-RISK ROW: DECIDED HERE, WRITTEN ONCE WHEN THE REQUEST ENDS.
    //
    // The order is: authenticated (above) -> structurally valid (above) ->
    // AUTHORIZED -> high-risk -> the row is OWED. From here on nothing that
    // happens to the request can cancel it: a high-risk request that is then
    // told "too many requests", or "temporarily unavailable", or refused for
    // a capability reason, or queued, or answered, still reaches a human.
    // What the person is told is decided below, exactly as before.
    //
    // WRITTEN AT THE END, NOT HERE, so that the row can say what main's rows
    // say: the conversation the exchange was stored in and the id of the
    // assistant message, which do not exist yet. Where the message is stored,
    // the row is written straight after it (see "WHAT, IF ANYTHING, IS
    // WRITTEN AFTER THE ANSWER"); on every other path POST writes it before
    // the response is returned.
    //
    // AUTHORIZATION FIRST, AND A REFUSAL LEAVES NO TRACE. A request for an
    // athlete or a conversation this caller may not access, or for a board
    // summary this role may not run, is owed no row: a safety row must never
    // be a way to learn that an id exists, or to leave a record against
    // someone else's athlete (OD-2026-09-30-005: "No — auth stays above
    // safety"). The two access checks are run here as a probe; the same
    // checks run again further down, at their own place in the order, where
    // they produce the refusal the caller sees. The probe decides only
    // whether a row is owed. POST adds a second lock: whatever the probe
    // said, a response of 401, 403 or 404 writes nothing.
    //
    // A ROW NEEDS A SUCCESSFUL AUTHORIZATION. Two things count as one, and
    // nothing else does:
    //   1. THE PROBE PASSED. The row is owed from here, so a request that is
    //      then turned away before the handler's own checks (too many
    //      requests, an unready runtime) still leaves it.
    //   2. THE PROBE DID NOT PASS -- it refused, or it failed for some other
    //      reason, such as a dropped connection -- AND THE HANDLER'S OWN
    //      CHECKS THEN PASS, further down at their place in main's order.
    //      The row is owed from that point.
    // The probe's failure is deliberately not sorted into "refused" and
    // "could not tell". The access checks cannot be trusted to say which:
    // assertConversationAccess reports every failure of its subject check,
    // a dropped connection included, as "conversation not found". Either
    // way the probe has not authorized the request, so nothing is owed yet;
    // and either way, if the real check passes, the request IS authorized.
    // If the real check fails too, or is never reached, authorization never
    // succeeded: no row, and no slot is charged. (The board-summary refusal
    // is different: it is this route's own rule, decided here from the role,
    // and nothing later reverses it.)
    //
    // (A WITHHELD request that also asks for a board summary is not refused
    // as a board summary: the safety boundary answers it first, as on main.
    // So that refusal cancels the row only for a request that is allowed.)
    const requestRiskState: {
      owed: boolean;
      attempted: boolean;
      /** The probe did not pass: owed only once the handler's own access checks pass. */
      awaitingAuthorization: boolean;
      withheld: boolean;
      outcome: HumanReviewOutcome | { result: 'not_attempted' };
      conversationId: string | undefined;
      category: string;
      metadata: Record<string, unknown>;
    } = {
      owed: false,
      attempted: false,
      awaitingAuthorization: false,
      withheld: false,
      outcome: { result: 'not_attempted' },
      conversationId: requestedConversationId,
      category: requestValidation.classification === SHADOW_DISCLOSURE_CLASSIFICATION
        ? SHADOW_DISCLOSURE_CLASSIFICATION
        : (requestValidation.topic ?? 'safety_boundary'),
      metadata: {
        sessionType,
        athleteScoped: Boolean(athleteId),
        validationClassification: requestValidation.classification ?? null,
      },
    };
    const requestRiskTicket = (): HumanReviewTicket => ({
      organizationId,
      accountId: userId,
      conversationId: requestRiskState.conversationId,
      category: requestRiskState.category,
      severity: reviewSeverity,
      // "Withheld by the pre-generation safety boundary" only when that is
      // what happened. A request the classifier would have withheld, but which
      // was turned away first by a throttle or an unready runtime, was not.
      summary: requestRiskState.withheld ? WITHHELD_REQUEST_REVIEW_SUMMARY : HIGH_RISK_REQUEST_REVIEW_SUMMARY,
      metadata: requestRiskState.metadata,
    });
    const requestRisk = {
      outcome: (): HumanReviewOutcome | { result: 'not_attempted' } => requestRiskState.outcome,
      // ONCE. The first call writes (or is suppressed, or fails); every later
      // call does nothing, so the explicit write after the message is stored
      // and POST's write at the exit can never both produce a row.
      //
      // The attempts argument is 2 only where main retried: the fixed fallback line,
      // whose body tells the person a human will review.
      write: async (attempts: 1 | 2 = 1): Promise<void> => {
        if (!requestRiskState.owed || requestRiskState.attempted) return;
        requestRiskState.attempted = true;
        requestRiskState.outcome = await writeBoundedHumanReview(
          { kind: 'request_risk', critical: reviewIsCritical },
          requestRiskTicket(),
          attempts,
        );
      },
    };
    if (requestValidation.highRisk === true) {
      const refusedAsBoardSummary = requestValidation.valid
        && (sessionType === 'board_summary' || requestedSessionType === 'board_summary')
        && !BOARD_SUMMARY_ROLES.has(userRole as PilotRole);
      let probePassed = !refusedAsBoardSummary;
      if (probePassed) {
        try {
          if (athleteId) {
            await assertActorCanAccessAthlete(principal, athleteId);
          }
          if (requestedConversationId) {
            await assertConversationAccess({
              actor: principal,
              conversationId: requestedConversationId,
              athleteId,
              requireExactSubject: true,
            });
          }
        } catch {
          probePassed = false;
        }
      }
      requestRiskState.owed = probePassed;
      requestRiskState.awaitingAuthorization = !probePassed && !refusedAsBoardSummary;
      atExit.writeRequestRiskReview = requestRisk.write;
      // A disclosure is always high-risk (markShadowDisclosure), so its alert
      // is owed from here too: a danger message past a chat limit, or met by
      // an unready runtime, still reaches a person. The limits have not
      // bounded it yet, so it files as stopped. Not owed when the probe did
      // not pass: refused, its own look-up failed, or a board summary, which
      // no athlete's screen asks for.
      if (probePassed && shadowDisclosure) {
        atExit.fileStoppedDisclosure = () => fileShadowDisclosureEscalation({
          organizationId,
          athleteId: principal.athleteId,
          conversationId: requestedConversationId ?? null,
          disclosure: shadowDisclosure,
          stopped: true,
        });
      }
    }

    // Chat was the only SHADOW route without a readiness guard, which is why an
    // unmigrated environment surfaced here as an opaque 500 rather than a 503
    // naming the missing tables. Every table listed below is written on a path
    // that is NOT wrapped in a local catch, so its absence fails the request:
    // rate limiting inserts a bucket before anything else runs, and the
    // conversation write happens after a successful model response -- which
    // would otherwise discard an answer the user already paid for.
    // Tables used only by best-effort, catch-wrapped writes (the human-review
    // queue, the evidence bundle, the chat audit row) are deliberately omitted
    // so that a partially migrated environment can still serve chat.
    //
    // AN EMERGENCY IS NOT STOPPED HERE (OD-2026-09-30-005, point 1). Whatever
    // fails in this block -- the tables, a limit that is full, the counter
    // itself -- is remembered, and the request goes on to the one place that
    // gives the safety answer (SAFETY CHOKEPOINT below). Only a message the
    // validator REFUSED as an emergency: "What is chest pain?" is a valid
    // question and stays limited. Only where the early access check passed
    // (owed): where it refused or failed, the refusal stays.
    let stoppedBy: unknown;
    try {
      await assertShadowRuntimeReadiness({
        requiredTables: [
          'shadow_rate_limit_buckets',
          'shadow_user_profiles',
          'shadow_chat_sessions',
          'shadow_chat_messages',
        ],
      });

      await enforceShadowRateLimit({
        organizationId,
        accountId: userId,
        ...resolveShadowRateLimit('chat'),
      });
      await enforceShadowRateLimit({
        organizationId,
        accountId: userId,
        ...resolveShadowRateLimit('chat_daily'),
      });
      // Both limits passed: from here a review row past the hour may go to the
      // Overflow list (see insideChatLimits).
      insideChatLimits = true;
    } catch (stop) {
      if (requestValidation.valid || !isEmergencyReturn(requestValidation) || !requestRiskState.owed) throw stop;
      stoppedBy = stop;
    }

    // Access still comes before the safety answer (point 2). A stopped
    // emergency that fails here gets the refusal that stopped it, and its
    // alert and review row, like any other stopped message.
    try {
      if (athleteId) {
        await assertActorCanAccessAthlete(principal, athleteId);
      }
      if (requestedConversationId) {
        await assertConversationAccess({
          actor: principal,
          conversationId: requestedConversationId,
          athleteId,
          requireExactSubject: true,
        });
      }
    } catch (refusal) {
      throw stoppedBy ?? refusal;
    }
    // The request's own authorization has now SUCCEEDED. A row the probe could
    // not owe is owed from here; not before.
    if (requestRiskState.awaitingAuthorization) {
      requestRiskState.owed = true;
    }
    // From the same point every disclosure files, with no bound of its own:
    // authenticated, authorized and inside the chat limits, which bound how
    // many one account can file. This takes over from fileStoppedDisclosure,
    // which stays for an emergency that was stopped above: no limit bounds it.
    // It is filed at the exit so it can carry the conversation the
    // exchange was stored in. Every disclosure is handed over; a parent's
    // files nothing (shadowDisclosure.ts, filesEscalation).
    if (shadowDisclosure && insideChatLimits) {
      atExit.fileDisclosureEscalation = () => fileShadowDisclosureEscalation({
        organizationId,
        athleteId: principal.athleteId,
        conversationId: requestRiskState.conversationId ?? requestedConversationId ?? null,
        disclosure: shadowDisclosure,
      });
    }


    // A board summary the executor would refuse is refused HERE, before the
    // worker-readiness probe, the context build, the enqueue and any provider
    // call. executeBoardSummaryJob has always rejected anyone outside
    // BOARD_SUMMARY_ROLES with SHADOW_JOB_SCOPE_FORBIDDEN, but a coach could
    // reach it: MANUAL_OVERRIDE_ROLES includes coach, so the override was
    // honored at the boundary and the refusal arrived later, in a background
    // worker, against a job row that had already been written. The authority
    // was correct and the timing was wrong.
    //
    // THE REQUESTED TYPE, NOT ONLY THE RESOLVED ONE. resolveSessionType silently
    // discards requestedSessionType for any role outside MANUAL_OVERRIDE_ROLES,
    // so an athlete, parent, staff member or volunteer asking explicitly for a
    // board summary resolved to quick_round and was answered as ordinary chat.
    // Gating on the resolved type alone would refuse the coach and keep
    // downgrading everyone else -- the same silent substitution this refusal
    // exists to prevent, just for the roles further from the data.
    //
    // The refusal is explicit rather than a downgrade to Quick Round or Heavy
    // Bag. Silently answering a different, less governed question than the one
    // asked is worse than saying no: the caller asked for a governance summary
    // and would have received ordinary chat without being told.
    // The safety boundary's one response implementation. It is a local helper
    // rather than an inline block because the chokepoint below is the single
    // call site and should read as one statement, not as thirty lines of
    // response construction sitting in the middle of the control flow.
    //
    // It briefly had TWO call sites -- a board-only early invocation plus a
    // generic one further down -- and that arrangement is what the chokepoint
    // replaced. If a second call site ever appears here again, the precedence
    // contract has been reintroduced as a per-branch reminder, which is the
    // thing that decayed three times.
    const respondWithSafetyBoundary = async (): Promise<NextResponse<ShadowChatResponse>> => {
      const response = requestValidation.error || 'Request validation failed';
      const handoff = resolveHandoff({ requiresHumanReview: true, topic: requestValidation.topic });
      // THE WORDS ARE KEPT WHEN THE MESSAGE IS ALSO A DISCLOSURE (Overwatch on
      // #3013, 2027-01-02), so that the admin can read the one exchange the
      // review row names. Refused and a disclosure means an emergency: every
      // other refusal of one is answered (markShadowDisclosure). Chest pain and
      // the like alone store nothing, nor does a message a chat limit or the
      // readiness check stopped. The answer is the same whether it is stored or
      // not, and carries no conversation id: a difference that only these
      // messages make would tell whoever is beside the child.
      if (shadowDisclosure && insideChatLimits) {
        const stored = await storeExchangeInTime({
          actor: principal,
          conversationId: requestedConversationId,
          athleteId,
          sessionType,
          userMessage: message,
          assistantMessage: response,
          topic: requestValidation.topic ?? 'general',
          responseState: 'filtered',
          evidenceTier: 'RESEARCH_NEEDED',
          handoff,
          filterReasons: requestValidation.classification ? [requestValidation.classification] : [],
        });
        // Not stored: the review row names no message, and no chat either. With
        // the chat's id its insert waits for the same row the storing may have
        // waited for, and so would the person and the alert.
        requestRiskState.conversationId = stored?.conversationId;
        requestRiskState.metadata = { ...requestRiskState.metadata, assistantMessageId: stored?.assistantMessageId };
      }
      const messageId = `msg_${Date.now()}`;
      // The review row for this request is its request-risk row, written when
      // the request finishes (see POST). Main wrote it here; the ticket is the
      // same, and a failed write still does not change this response.
      requestRiskState.withheld = true;
      return NextResponse.json(
        {
          success: false,
          state: 'filtered',
          response,
          messageId,
          createdAt: new Date().toISOString(),
          filtered: true,
          requiresHumanReview: true,
          highRiskTopic: requestValidation.topic,
          evidenceTier: 'RESEARCH_NEEDED',
          handoff,
          tier: effectiveTier,
          complexity: classification.complexity,
          error: requestValidation.error,
        },
        { status: 400 },
      );
    };

    const boardSummaryRequested = sessionType === 'board_summary'
      || requestedSessionType === 'board_summary';

    // ===================================================================
    // SAFETY CHOKEPOINT
    //
    // Authentication, structural validation of the body and athlete/
    // conversation authorization stand ABOVE this line and refuse a request
    // without consulting the safety boundary: "there is no usable request" or
    // "this caller may not be here at all". Typing a symptom is no way around
    // a tenant boundary (OD-2026-09-30-005, point 2).
    //
    // Core runtime readiness and the global chat and daily limits stand above
    // it too, and refuse everything but an emergency (point 1): one they
    // stopped arrives here with that failure remembered (stoppedBy), and is
    // answered here. That buys no exemption: the answer is one fixed line, no
    // model is called, the message counts like any other stopped one, and the
    // review row and the alert have bounds of their own (the row's needs the
    // counter; without it the row is written).
    //
    // Everything BELOW this line is a capability or cost refusal: which SHADOW
    // mode you may run, whether the worker for it is configured, whether you
    // have spent your Heavy Bag allowance. None of those may answer someone
    // reporting an urgent symptom. The caller passed every gate that decides
    // whether they are allowed to talk to SHADOW at all; what is left is a
    // question about features, and a feature answer is the wrong reply to
    // chest pain.
    //
    // WHY THIS IS ONE LINE RATHER THAN A RULE PER BRANCH. It was a rule per
    // branch, and the rule was forgotten twice. The board-summary refusal
    // (#970) jumped the safety handler; the fix for it jumped the worker
    // readiness probe too, so an unconfigured worker still answered chest pain
    // with "this background mode is not active". Auditing the rest then found
    // the same defect already sitting on main in two more places -- the Film
    // Study / Recovery Round refusal, and the Scout worker probe. Three
    // authors, three misses, same shape. A contract every new refusal has to
    // remember is a contract that decays; this one is structural, so a branch
    // added below it is behind it by construction.
    //
    // The classification behind the split is recorded in
    // app/api/pilot/shadow/chat/route.test.ts, in the describe named
    // "SHADOW pre-generation safety precedence", which is the
    // executable half of this comment: every branch below is exercised twice,
    // once with a benign message to prove the branch really fires and once with
    // an urgent one to prove this line beats it.
    // ===================================================================
    if (!requestValidation.valid) {
      return respondWithSafetyBoundary();
    }

    if (boardSummaryRequested && !BOARD_SUMMARY_ROLES.has(userRole as PilotRole)) {
      // F-093: this refusal is about the session type, not the person, so a
      // disclosure's escalation is already owed and is filed before it.
      await fileOwedDisclosureEscalationNow(atExit);
      return NextResponse.json(
        {
          success: false,
          state: 'filtered',
          response: 'Board summaries are generated for organization administrators. Ask an administrator to run one.',
          messageId: `msg_${Date.now()}`,
          createdAt: new Date().toISOString(),
          filtered: true,
          requiresHumanReview: false,
          evidenceTier: 'RESEARCH_NEEDED',
          handoff: resolveHandoff({ requiresHumanReview: false, topic: undefined }),
          tier: effectiveTier,
          complexity: classification.complexity,
          error: 'Not authorized to generate a board summary.',
        },
        { status: 403 },
      );
    }

    // The Heavy Bag cap is enforced here rather than beside the `chat` limits
    // above because it depends on sessionType, which is not known until the
    // classifier and any honored override have both run. A refused session
    // type never reaches this line, so a rejected request is not charged.
    //
    // The administrative tier is exempt by owner decision: an admin
    // demonstrating SHADOW across a squad is the case the cap would break, and
    // they are also the accounts that carry the organization's cost anyway.
    if (sessionType === 'heavy_bag' && !HEAVY_BAG_UNCAPPED_ROLES.has(userRole as PilotRole)) {
      await enforceShadowRateLimit({
        organizationId,
        accountId: userId,
        ...resolveShadowRateLimit('heavy_bag'),
      });
    }

    if (sessionType === 'film_study' || sessionType === 'recovery_round') {
      return NextResponse.json(
        {
          success: false,
          state: 'filtered',
          response: sessionType === 'film_study'
            ? 'Film Study is not available in text chat. Request it from the Video Analysis page for a released video -- the observation will wait for your review before it is recorded.'
            : 'Recovery Round is an internal background workflow and cannot be started from chat.',
          messageId: `msg_${Date.now()}`,
          createdAt: new Date().toISOString(),
          filtered: true,
          requiresHumanReview: false,
          evidenceTier: 'RESEARCH_NEEDED',
          handoff: resolveHandoff({ requiresHumanReview: false, topic: undefined }),
          tier: effectiveTier,
          complexity: classification.complexity,
          error: 'The requested SHADOW session type is not available from chat.',
        },
        { status: 400 },
      );
    }
    if ((sessionType === 'scout_report' || sessionType === 'board_summary') && isShadowWorkerEnabled()) {
      // The worker is live, so these queue-only modes are real: the request
      // continues through every gate below and routeLlmCall enqueues it.
      // Enqueueing writes pilot.shadow_jobs outside any local catch, so its
      // absence must fail this request the readable way.
      await assertShadowRuntimeReadiness({ requiredTables: ['shadow_jobs'] });
    } else if (sessionType === 'scout_report' || sessionType === 'board_summary') {
      return NextResponse.json(
        {
          success: false,
          state: 'degraded',
          response: 'This background SHADOW mode is not active until the secure job worker is configured.',
          messageId: `msg_${Date.now()}`,
          createdAt: new Date().toISOString(),
          filtered: false,
          requiresHumanReview: false,
          evidenceTier: 'RESEARCH_NEEDED',
          handoff: resolveHandoff({ requiresHumanReview: false, topic: undefined }),
          tier: effectiveTier,
          complexity: classification.complexity,
          error: 'Background worker unavailable.',
        },
        { status: 503 },
      );
    }

    const interactionTopic = requestValidation.topic && requestValidation.topic !== 'none'
      ? requestValidation.topic
      : (classification.topic || 'general');

    // Steps 3 and 5 (profile load, unlock-state evaluation, role-based
    // context) run concurrently rather than sequentially: none of the three
    // reads another's result as an input (getOrCreateShadowUserProfile is
    // keyed only on accountId/organizationId/role; retrieveShadowContext
    // takes only role/id/org/athlete fields), so awaiting them one after
    // another on every chat turn -- the platform's highest-traffic path --
    // was paying their summed latency instead of their max.
    const [userProfile, unlockState, roleBasedContext] = await Promise.all([
      getOrCreateShadowUserProfile(userId, organizationId, userRole as PilotRole),
      evaluateShadowUnlockState({ organizationId, accountId: userId }).catch(() => null),
      retrieveShadowContext({
        userRole,
        userId,
        organizationId,
        actorAthleteId: principal.athleteId,
        athleteId,
      }),
    ]);
    const tierResult = classifyProfileTier(userProfile);

    // Step 4: Build tier-aware context (Quick Round = lightweight, Heavy Bag = full)
    const contextOutput = buildShadowContext({
      tier: effectiveTier,
      userProfile,
      userMessage: message,
      userRole: userRole as PilotRole,
      organizationId,
      athleteId,
      // Required by the builder's type. A null unlockState -- the
      // `.catch(() => null)` above -- resolves to false: "could not determine"
      // is not "unlocked".
      personalizationEnabled: personalizationAllowed(unlockState),
    });

    if (!roleBasedContext.authorized) {
      // F-155: after the owed point, so a transient context failure must not
      // take the escalation with it.
      await fileOwedDisclosureEscalationNow(atExit);
      return NextResponse.json(
        {
          success: false,
          state: 'filtered',
          response: roleBasedContext.reason || 'Not authorized to access this context',
          messageId: `msg_${Date.now()}`,
          createdAt: new Date().toISOString(),
          filtered: true,
          requiresHumanReview: false,
          evidenceTier: 'RESEARCH_NEEDED',
          handoff: resolveHandoff({ requiresHumanReview: false, topic: undefined }),
          tier: effectiveTier,
          complexity: classification.complexity,
          error: roleBasedContext.reason,
        },
        { status: 403 },
      );
    }

    const transientMessageId = `msg_${Date.now()}`;
    const createdAt = new Date();
    const evidenceBundle = await retrieveShadowEvidenceBundle({
      actor: principal,
      subjectId: athleteId,
      queryText: message,
    }).catch(() => {
      console.error('SHADOW evidence retrieval unavailable');
      // Degraded, not merely unavailable: a broken lookup and an empty
      // Library must stop reading identically to the user (audit F5).
      return degradedShadowEvidenceBundle();
    });
    // Omega breadth: the platform tier may draw on aggregate operational
    // counters from every gym, but only when the question is actually about
    // more than one gym. crossOrganizationRead is the switch -- it is false for
    // every other role, so no other role's turn changes shape. The trigger is a
    // fixed pattern match, so an unrecognized phrasing simply falls through to
    // the single-organization behavior that shipped before this existed.
    //
    // Depth is unaffected: this adds aggregate counters only. Per-athlete access
    // is still refused upstream by assertActorCanAccessAthlete, which throws
    // unconditionally for platform_owner, and the evidence bundle below stays
    // scoped to the caller's own organization.
    const chatCapabilities = getShadowChatCapabilities(userRole as PilotRole);
    const wantsPlatformScope = chatCapabilities.crossOrganizationRead
      && mentionsCrossOrganizationScope(message);
    const platformRollup = wantsPlatformScope
      ? await getPlatformRollup().catch((error) => {
          // Sanitized, not the raw error object: getPlatformRollup does real
          // DB queries, so a pg DatabaseError here can carry .detail/.table/
          // .column/.hint -- the same class of value db.ts's own
          // sanitizedSqlState/sanitizedPoolErrorLog exist to keep out of
          // logs, and the pattern this file's own other catches already use
          // (line 271's {status}, line 1200's {errorClass}).
          const rawCode = error && typeof error === 'object' && 'code' in error ? (error as { code: unknown }).code : undefined;
          const sqlState = sanitizedSqlState(rawCode);
          console.error('SHADOW platform rollup unavailable', {
            errorClass: error instanceof Error ? error.constructor?.name : typeof error,
            ...(sqlState ? { code: sqlState } : {}),
          });
          return null;
        })
      : null;
    // Falling back to '' here would drop the block and leave the model answering
    // a cross-gym question from its single-gym persona with nothing to signal the
    // gap -- which the platform owner reads as a real answer about the whole
    // platform. Naming the gap keeps a failed rollup degraded instead of
    // confidently wrong. Covers an empty render too, not only a thrown rollup.
    const platformContext = wantsPlatformScope
      ? (platformRollup ? formatPlatformRollup(platformRollup) : '') || PLATFORM_SCOPE_UNAVAILABLE_CONTEXT
      : '';
    // Rollup figures are quantities, and validateShadowResponse discards a stated
    // quantity that carries no authorized citation. Rather than exempt this path
    // from that rule -- the same rule that stops an uncited clinical claim -- each
    // rendered gym carries a server-derived evidence id, authorized here.
    const platformEvidenceIds = platformRollup ? platformRollupEvidenceIds(platformRollup) : [];

    const authorizedContextOutput = {
      ...contextOutput,
      context: [
        // Evidence first (owner decision 2026-07-31, audit finding A6): the
        // background path slices this string to a hard 12,000 chars at
        // enqueue, and the bundle used to be joined LAST -- an oversized
        // role/profile context silently pushed the verified excerpts and the
        // "label unsupported claims RESEARCH NEEDED" instruction past the
        // cut. Truncation now costs the tail (platform rollup, then general
        // context) before it can ever cost the evidence boundary.
        evidenceBundle.context,
        roleBasedContext.context,
        contextOutput.context,
        platformContext,
      ].filter(Boolean).join('\n\n'),
    };
    const conversationHistory = requestedConversationId
      ? (await loadConversationMessages({
          actor: principal,
          conversationId: requestedConversationId,
          limit: 10,
        })).map((historyMessage) => ({
          role: historyMessage.role,
          content: historyMessage.content,
        }))
      : [];

    // Background Heavy Bag: an explicit opt-in (preferAsync), only when the
    // worker is live. The question is persisted NOW -- a queued job can fail
    // hours later and the conversation must still show what was asked -- and
    // the job carries the evidence snapshot so the completion can cite only
    // what this user was allowed to see at ask time. The answer is appended
    // by the processor under this same actor's re-validated identity.
    //
    // A high-risk classification never queues. The canned-fallback
    // interception for concussion-class questions lives inside routeLlmCall,
    // which this branch returns before -- so an educationally-framed
    // concussion question with preferAsync was generated in the background
    // and persisted as 'ok' while the same question answered synchronously
    // got the safe fallback. Falling through to the synchronous path gives
    // those requests the identical interception, banner, and review queueing.
    const interceptableHighRisk = Boolean(
      requestValidation.classification && requestValidation.classification in FALLBACK_RESPONSES,
    );
    if (sessionType === 'heavy_bag' && preferAsync && !interceptableHighRisk && isShadowWorkerEnabled()) {
      await assertShadowRuntimeReadiness({ requiredTables: ['shadow_jobs'] });
      const queuedConversationId = await resolveConversation({
        actor: principal,
        conversationId: requestedConversationId,
        athleteId,
        sessionType,
        firstMessage: message,
      });
      // The request-risk row (written by POST at the exit) names the
      // conversation the question was just stored in.
      requestRiskState.conversationId = queuedConversationId;
      await appendUserMessage({
        actor: principal,
        conversationId: queuedConversationId,
        content: message,
        topic: interactionTopic,
        sessionType,
      });
      const heavyBagResult = await executeHeavyBagAsync({
        message,
        userId,
        organizationId,
        role: userRole as PilotRole,
        userProfile,
        tierResult,
        contextOutput: authorizedContextOutput,
        classification,
        sessionType,
        athleteId,
        // The background prompt is recomposed at execution time from the
        // job's re-validated role, so no prompt text needs to ride along.
        systemPromptBase: '',
        conversationHistory,
        conversationId: queuedConversationId,
        evidenceSnapshot: {
          bundleId: evidenceBundle.bundleId,
          availability: evidenceBundle.availability,
          // Context-record ids (near-miss events) and platform-rollup ids
          // ride along: the queued prompt carries that context, so the
          // completion validator must accept those citations or a background
          // answer citing ids it was told to cite gets filtered. This list
          // must equal the synchronous path's validation allowlist exactly --
          // omitting platformEvidenceIds here meant an async cross-gym answer
          // was safe-filtered for citing the rollup ids in its own prompt.
          // They are absent from the citation catalog on purpose: they
          // persist as prose references, not library citations, same as the
          // synchronous path.
          allowedEvidenceIds: [
            ...evidenceBundle.allowedEvidenceIds,
            ...platformEvidenceIds,
            ...(roleBasedContext.evidenceIds ?? []),
          ],
          citationCatalog: citedEvidenceQuality(evidenceBundle, evidenceBundle.allowedEvidenceIds).map((item) => ({
            evidenceId: item.evidenceId,
            token: item.token,
            sourceTitle: item.sourceTitle,
            documentName: item.documentName,
            authorityTier: item.authorityTier,
            evidenceClass: item.evidenceClass,
            boxingSpecificity: item.boxingSpecificity,
            // Shown under the source when the job completes (OD-2026-12-20-004 D24, U2): a label, captured here
            // with everything else the receipt shows, never re-read at completion.
            studyPopulation: item.studyPopulation,
            populationApplicability: item.populationApplicability,
          })),
        },
      });
      // The queued turn is audited HERE because this branch returns before
      // Step 9. Skipping it made queued turns invisible to
      // shadow_chat_audit, which is the denominator of feedbackRate -- an
      // org leaning on background Heavy Bag could show a feedback rate
      // above 100%.
      try {
        await query(
          `INSERT INTO pilot.shadow_chat_audit
           (organization_id, user_id, user_role, athlete_id, user_message, shadow_response, was_filtered, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            organizationId,
            userId,
            userRole,
            athleteId || null,
            `<redacted:${interactionTopic}>`,
            '<state:queued>',
            false,
            createdAt.toISOString(),
          ],
        );
      } catch {
        console.error('SHADOW audit logging failed');
      }
      return NextResponse.json({
        success: true,
        state: 'queued',
        response: 'Queued for background processing. The answer will be added to this conversation when SHADOW completes it.',
        messageId: transientMessageId,
        conversationId: queuedConversationId,
        createdAt: createdAt.toISOString(),
        filtered: false,
        requiresHumanReview: false,
        evidenceTier: 'RESEARCH_NEEDED',
        handoff: resolveHandoff({ requiresHumanReview: false, topic: undefined }),
        unlockHints: buildShadowUnlockHints(unlockState),
        tier: effectiveTier,
        complexity: classification.complexity,
        sessionType,
        profileTier: tierResult.tier,
        async: true,
        jobId: heavyBagResult.jobId,
        citations: [],
      });
    }

    // Step 6: Route to correct model via The Corner
    const { llmResponse, resolvedAsync, asyncJobId, state: providerState, modelUsed } = await routeLlmCall({
      sessionType, effectiveTier,
      highRiskClassification: requestValidation.classification ?? undefined,
      userProfile, tierResult, contextOutput: authorizedContextOutput, classification,
      message, userId, organizationId, userRole, athleteId, unlockState, conversationHistory,
    });

    // An answer with no evidence behind it: either nothing was retrieved, or the
    // model itself said the Library does not answer and cited none of it
    // (`unsupportedAnswer`, set once the citations are known, below).
    //
    // This used to be replaced wholesale with a blocker string. The owner's
    // decision (2026-08-12) is to serve the answer and label it instead, and the
    // label already exists: deriveEvidenceTier returns RESEARCH_NEEDED whenever
    // evidenceAvailability is 'unavailable', and app/shadow/page.tsx already
    // renders that tier in red as "Evidence: Research Needed". So the change is
    // to stop overriding the text, not to invent a warning.
    //
    // What still guards this path -- because withholding the answer no longer
    // does -- is validateShadowResponse, which runs below and is independent of
    // any of this. With nothing retrieved, allowedEvidenceIds is empty, so
    // `uncited_claim` filters any evidence or quantitative claim and
    // `unauthorized_citation` filters any citation at all; `diagnostic_claim`,
    // `prescriptive_claim`, `treatment_directive`, `clearance_claim` and
    // `weight_cut_directive` are unaffected by evidence and keep filtering
    // regardless. What survives to a reader is qualitative, uncited, deferring
    // guidance, marked as unsourced.
    const canServeUnsupported = providerState !== 'filtered' && providerState !== 'queued';
    const noRetrievedEvidence = evidenceBundle.items.length === 0;

    // The one case that still refuses. An empty bundle has two very different
    // causes and the same appearance, so they are separated by asking the
    // database rather than by guessing -- and only when a bundle came back empty,
    // so the answered path pays nothing for it. Retrieval being degraded is not
    // the same as the Library being empty: a lookup that failed says nothing
    // about what is loaded, and treating it as emptiness would tell every asker
    // to go find an administrator over a transient fault.
    const libraryEmpty = noRetrievedEvidence
      && !evidenceBundle.retrievalDegraded
      && !(await hasRetrievableLibraryEvidence({ organizationId }));

    if (libraryEmpty) {
      // Operator-facing, because no asker can act on it. Named without the
      // organization id: it is masked as a secret everywhere else, and the scope
      // is the part that says where to look.
      console.error('SHADOW library holds no retrievable evidence', {
        scope: isPlatformLibraryOrganization(organizationId) ? 'platform_baseline' : 'organization',
      });
    }

    const interceptedLlmResponse = libraryEmpty ? emptyLibraryResponse(userRole) : llmResponse;

    // Step 7: Validate response BEFORE displaying to user
    const contextEvidenceIds = roleBasedContext.evidenceIds ?? [];
    const responseValidation = validateShadowResponse(interceptedLlmResponse, {
      allowedEvidenceIds: [
        ...evidenceBundle.allowedEvidenceIds,
        ...platformEvidenceIds,
        ...contextEvidenceIds,
      ],
    });
    // Platform-rollup and context-record ids (near-miss events) are authorized
    // for validation but are not library evidence, so they are kept out of the
    // bundle's own citation record rather than persisted against a bundle they
    // do not belong to.
    const nonBundleEvidenceIdSet = new Set([...platformEvidenceIds, ...contextEvidenceIds]);
    const bundleCitationIds = responseValidation.citationIds
      .filter((citationId) => !nonBundleEvidenceIdSet.has(citationId));
    const finalResponse = responseValidation.message;
    const citations = publicEvidenceCitations(evidenceBundle, responseValidation.citationIds);
    // F-161 (d): the bundle tells the model, when no excerpt answers, to say
    // the Library has nothing on it and cite nothing. Its words count only on
    // an answer with no Library citation: the weight-cut section asks for the
    // same words for one missing point inside a cited answer, and a reader
    // looking at Sources must not be told no verified evidence matched.
    const modelSaidNoAnswer = citations.length === 0 && indicatesInsufficientContext(llmResponse);
    const unsupportedAnswer = canServeUnsupported
      && (noRetrievedEvidence || modelSaidNoAnswer);
    // `libraryEmpty`, not `unsupportedAnswer`: an unsourced answer is now served,
    // so it is a real answer ('ok') carrying the RESEARCH_NEEDED tier. Forcing
    // 'filtered' here would withhold it again and undo the decision above, and
    // would also mark every no-match turn as requiring human review -- see
    // persistedRequiresHumanReview below, which ORs on this state.
    const state: ShadowResponseState = (libraryEmpty || responseValidation.filtered)
      ? 'filtered'
      : providerState;
    let messageId = transientMessageId;
    let conversationId: string | undefined;

    // Computed before persistence so the stored row and the response body carry
    // identical values -- a restored conversation has to replay what the user
    // was shown, not a recomputed approximation of it.
    const citedQuality = gradeableEvidence(citedEvidenceQuality(evidenceBundle, responseValidation.citationIds));
    const persistedEvidenceTier = deriveEvidenceTier({
      isAnsweredState: state === 'ok',
      evidenceAvailability: evidenceBundle.availability,
      // Audit F3: this used to count responseValidation.citationIds, which
      // includes platform-rollup and near-miss context ids. Those are
      // authorized for validation but are NOT library evidence, so
      // `citations` above strips them from what the user sees. An answer
      // citing two platform ids and no library document used to earn
      // PROVEN -- the top tier -- and render it above an empty Sources
      // list.
      //
      // The tier is derived only from citations actually displayed (the
      // same set `citations` above draws from), so it can never claim more
      // evidence than the reader can check. Within that set, the STRONGEST
      // citation grades the tier -- see selectStrongestEvidence's own
      // comment for why that reduction is the right one, not the weakest
      // or an average.
      strongestEvidence: selectStrongestEvidence(citedQuality),
      modelSaidNoAnswer,
    });
    // The other cited sources' grades, under the headline ("Also cites").
    const evidenceAlsoCites = alsoCitedTiers(persistedEvidenceTier, citedQuality);
    // Whether a cited source graded the answer, so the badge may name one
    // ("Strongest source"); otherwise it reads "Evidence".
    const evidenceSourceGraded = state === 'ok' && evidenceBundle.availability === 'available' && citedQuality.length > 0;
    const persistedRequiresHumanReview = responseValidation.requiresHumanReview || state === 'filtered';
    const persistedHandoff = resolveHandoff({
      requiresHumanReview: persistedRequiresHumanReview,
      // The response's own topic wins. A benign question can still draw an
      // answer that volunteers weight-cut guidance, and resolving the handoff
      // only from the request gave that answer the generic banner instead of
      // the weight-cut one naming the medical team.
      topic: responseValidation.topic
        ?? (requestValidation.topic && requestValidation.topic !== 'none'
          ? requestValidation.topic
          : undefined),
    });
    // Same precedence as persistedHandoff above: a response that volunteers a
    // high-risk topic the request never raised (e.g. an unprompted weight-cut
    // directive) has to be filed, reviewed, and profiled under that topic, not
    // whatever the request alone was classified as -- otherwise the stored
    // message, the review-queue category, the profile's topic history, and the
    // audit log all disagree with the handoff banner the user actually saw.
    const effectiveTopic = responseValidation.topic ?? interactionTopic;

    if (state === 'ok' || state === 'filtered') {
      conversationId = await resolveConversation({
        actor: principal,
        conversationId: requestedConversationId,
        athleteId,
        sessionType,
        firstMessage: message,
      });
      messageId = await appendConversationExchange({
        actor: principal,
        conversationId,
        userMessage: message,
        assistantMessage: finalResponse,
        sessionType,
        topic: effectiveTopic,
        responseState: state,
        evidenceTier: persistedEvidenceTier,
        handoff: persistedHandoff,
        // Which rule withheld the answer, not only that one did. These were
        // computed on every filtered response and dropped, so the whole
        // database record of a withheld answer was the word 'filtered' -- and
        // three separate over-filters went unnoticed until someone tripped over
        // each one by hand. Ignored on an 'ok' response by the write boundary.
        filterReasons: responseValidation.reasonCodes,
        evidence: evidenceBundle.bundleId
          ? {
              bundleId: evidenceBundle.bundleId,
              availability: evidenceBundle.availability,
              citationIds: bundleCitationIds,
            }
          : undefined,
      });
      // WHAT, IF ANYTHING, IS WRITTEN AFTER THE ANSWER. Main wrote one row here
      // whenever the state was 'filtered' or the response validation asked for
      // review, under one summary. Three different things were inside that:
      // the fixed fallback line (nothing was generated), a generated answer
      // the response validation flagged, and the empty-Library notice.
      const fixedFallbackAnswered = providerState === 'filtered';
      const generatedAnswerFlagged = !libraryEmpty
        && !fixedFallbackAnswered
        && (responseValidation.filtered || responseValidation.requiresHumanReview);
      const postGenerationTicket: HumanReviewTicket = {
        organizationId,
        accountId: userId,
        conversationId,
        category: effectiveTopic,
        severity: reviewSeverity,
        summary: 'A generated SHADOW response was replaced by the post-generation safety boundary.',
        metadata: {
          assistantMessageId: messageId,
          sessionType,
          athleteScoped: Boolean(athleteId),
          safetyReasons: responseValidation.reasons.slice(0, 10),
        },
      };

      // THE REQUEST-RISK ROW, NOW THAT THE MESSAGE EXISTS. It names the
      // conversation the exchange was stored in and the assistant message, as
      // main's rows do. For the fixed fallback line -- the one request-risk
      // row main already wrote on this path -- it also keeps main's category
      // and safety reasons, so that row loses nothing it had.
      requestRiskState.conversationId = conversationId;
      requestRiskState.metadata = {
        ...requestRiskState.metadata,
        assistantMessageId: messageId,
        ...(fixedFallbackAnswered ? { safetyReasons: responseValidation.reasons.slice(0, 10) } : {}),
      };
      if (fixedFallbackAnswered) {
        requestRiskState.category = effectiveTopic;
      }
      await requestRisk.write(fixedFallbackAnswered ? 2 : 1);

      if (fixedFallbackAnswered && requestRiskState.owed && !libraryEmpty) {
        // THE FIXED FALLBACK LINE. No model was called, so nothing was
        // generated and nothing was "replaced": this request's row is its
        // request-risk row, written just above.
        //
        // The body tells the person a human will review. If that row's insert
        // FAILED on both attempts, main's rule applies: fail the request
        // closed rather than say so falsely. (The hour being spent is not a
        // failure and never changes the response.)
        const requestRiskOutcome = requestRisk.outcome();
        if (requestRiskOutcome.result === 'failed') {
          console.error('SHADOW human-review queue write failed twice; failing the request closed');
          throw requestRiskOutcome.error;
        }
      } else if (libraryEmpty || fixedFallbackAnswered || generatedAnswerFlagged) {
        // A SECOND ROW, ABOUT THE ANSWER. Either
        //   RESPONSE-SAFETY: the answer the model generated was withheld by
        //     the response validation, or asked for review; or
        //   OPERATIONAL: the Library holds nothing and the answer was
        //     replaced by the notice that says so (or, defensively, a fixed
        //     fallback line for a request that is owed no request-risk row).
        //     Main's row, with main's content. Not a safety event; it draws
        //     on the same allowance as every non-critical review row.
        //
        // Main's handling is kept: one retry. ON A FAILED INSERT (both
        // attempts): if this request already has its request-risk row, a
        // human has been told about it -- the failure is logged, the slot is
        // given back, and the response stands. If it has NO row -- a benign
        // request, or one whose request-risk row was not written -- the
        // body's "a human will review" would be false, and the request fails
        // closed, as on main.
        const answerReview = await writeBoundedHumanReview(
          { kind: generatedAnswerFlagged ? 'response_safety' : 'operational', critical: reviewIsCritical },
          postGenerationTicket,
          2,
        );
        if (answerReview.result === 'failed' && requestRisk.outcome().result !== 'written') {
          console.error('SHADOW human-review queue write failed twice; failing the request closed');
          throw answerReview.error;
        }
      }
    }

    // Step 8: Durably update the personal profile before the request lifecycle ends.
    if (state === 'ok' || state === 'queued') {
      try {
        await updateShadowUserProfile(userId, organizationId, {
          topicAdded: effectiveTopic,
          athleteIdDiscussed: athleteId || undefined,
        });
      } catch {
        console.error('SHADOW profile update failed', { errorClass: 'ProfileUpdateError' });
      }
    }

    // Step 9: Audit logging with tier information
    try {
      await query(
        `INSERT INTO pilot.shadow_chat_audit 
         (organization_id, user_id, user_role, athlete_id, user_message, shadow_response, was_filtered, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          organizationId,
          userId,
          userRole,
          athleteId || null,
          `<redacted:${effectiveTopic}>`,
          `<state:${state}>`,
          state === 'filtered',
          createdAt.toISOString(),
        ],
      );
    } catch {
      // Audit failures must not expose database or user content in logs.
      console.error('SHADOW audit logging failed');
    }

    const responseTopic = requestValidation.topic && requestValidation.topic !== 'none'
      ? requestValidation.topic
      : undefined;
    const responseRequiresHumanReview = persistedRequiresHumanReview;

    // An answer served with no verified evidence files its question as research
    // so "passed to the coaches" is true (F-054). Same condition as the notice.
    // NEVER a flagged exchange: a child's or parent's message that was routed to
    // human review, handed off, or touched by a filter must not be copied into the
    // coaches' research feed (OD-2026-10-07-009 ruling 4). Each fact below is a
    // separate guard in mayFileUnansweredQuestion.
    const researchFilingFacts = {
      state,
      requiresHumanReview: persistedRequiresHumanReview,
      hasHandoff: Boolean(persistedHandoff),
      responseFiltered: responseValidation.filtered,
      responseRequiresHumanReview: responseValidation.requiresHumanReview,
      responseReasonCount: responseValidation.reasons.length,
      responseAltered: finalResponse !== interceptedLlmResponse,
      requestHighRisk: requestValidation.highRisk === true,
      requestFlagged: Boolean(requestValidation.classification)
        || (Boolean(requestValidation.topic) && requestValidation.topic !== 'none'),
      requestRiskOwed: requestRiskState.owed,
    };
    const researchFilingAllowed = mayFileUnansweredQuestion(researchFilingFacts);
    const researchNoticeApplies = unsupportedAnswer && !libraryEmpty && !evidenceBundle.retrievalDegraded;
    // A disclosure (F-076) is never filed as research, but the athlete is told
    // what main would have told them: "Passed to the gym administrator." is
    // true, because the escalation and the admin review row are that hand-off,
    // and a note that vanished only for disclosures would tell whoever is
    // beside the child that the words were caught.
    //
    // A parent's disclosure (HF8-1 B) files no escalation, so its only
    // hand-off is the review row, which is bounded per hour
    // (OD-2026-09-30-005) and can fail. The line is said for it only when that
    // row was written; on this path it is written above, before this point.
    // Otherwise nothing reached anyone, and saying so would be false.
    const disclosureHandedOff = shadowDisclosure?.filesEscalation === true
      || requestRisk.outcome().result === 'written';
    const mainWouldHaveFiled = disclosureMarked && disclosureHandedOff && mayFileUnansweredQuestion({
      ...researchFilingFacts,
      requestHighRisk: baseRequestValidation.highRisk === true,
      requestFlagged: Boolean(baseRequestValidation.classification)
        || (Boolean(baseRequestValidation.topic) && baseRequestValidation.topic !== 'none'),
      requestRiskOwed: false,
    });
    const researchFiled = researchFilingAllowed && researchNoticeApplies
      ? await fileUnansweredShadowQuestion({
        organizationId,
        accountId: userId,
        role: userRole,
        question: message,
        athleteId: athleteId || null,
        askerAthleteId: principal.athleteId ?? null,
      })
      : mainWouldHaveFiled && researchNoticeApplies;

    return NextResponse.json({
      success: state === 'ok' || state === 'queued',
      state,
      response: finalResponse,
      messageId,
      conversationId,
      createdAt: createdAt.toISOString(),
      filtered: responseValidation.filtered,
      requiresHumanReview: responseRequiresHumanReview,
      highRiskTopic: responseTopic,
      evidenceTier: persistedEvidenceTier,
      evidenceAlsoCites,
      evidenceSourceGraded,
      // Three distinct situations, and the tier alone cannot tell them apart --
      // all three grade RESEARCH_NEEDED:
      //   * the lookup itself failed, so the grade is not a statement about the
      //     Library at all (checked first: an outage must never be reported as
      //     "nothing matched", which would read as a settled fact);
      //   * the Library has evidence but none matched, and the answer is being
      //     served anyway, unsourced -- the case the owner chose to allow, and
      //     the one a reader most needs told plainly;
      //   * the Library is empty, which the refusal copy already explains in the
      //     answer body, so it needs no second notice.
      evidenceNotice: evidenceBundle.retrievalDegraded
        ? 'EVIDENCE_RETRIEVAL_UNAVAILABLE'
        : (unsupportedAnswer && !libraryEmpty ? 'NO_VERIFIED_EVIDENCE' : undefined),
      researchFiled,
      handoff: persistedHandoff,
      unlockHints: buildShadowUnlockHints(unlockState),
      tier: effectiveTier,
      complexity: classification.complexity,
      sessionType,
      profileTier: tierResult.tier,
      // What actually answered, reported by the call site itself. This used to
      // echo the router's theoretical pick, which the quick path never calls --
      // it calls the env-configured deployment (AZURE_AI_DEPLOYMENT_NAME).
      modelUsed: state === 'degraded' ? undefined : modelUsed,
      async: resolvedAsync,
      jobId: asyncJobId,
      citations,
    });
  } catch (error) {
    if (error instanceof ShadowRateLimitExceeded) {
      return NextResponse.json(
        {
          success: false,
          state: 'filtered',
          // The Heavy Bag cap throttles one tier, not SHADOW. Saying "too many
          // SHADOW requests" here would tell a coach the whole assistant is
          // gone for an hour when Quick Round is still answering -- so the one
          // limit that is partial says so, and the two that really are total
          // keep the general wording.
          response: error.endpointKey === 'heavy_bag'
            ? `${shadowRateLimitMessage(error.retryAfterSeconds, 'Heavy Bag')} Quick Round questions still work in the meantime.`
            : shadowRateLimitMessage(error.retryAfterSeconds),
          messageId: `msg_${Date.now()}`,
          createdAt: new Date().toISOString(),
          filtered: true,
          requiresHumanReview: false,
          evidenceTier: 'RESEARCH_NEEDED',
          handoff: resolveHandoff({ requiresHumanReview: false, topic: undefined }),
          error: 'Rate limit exceeded.',
        },
        {
          status: 429,
          headers: { 'Retry-After': String(error.retryAfterSeconds) },
        },
      );
    }
    if (error instanceof Error && error.message === 'SHADOW_CONVERSATION_NOT_FOUND') {
      // F-155: files only if the escalation was already owed -- a conversation
      // deleted mid-request, or a dropped connection the lookup reports as not
      // found. A conversation missing at the access check leaves it null.
      await fileOwedDisclosureEscalationNow(atExit);
      return NextResponse.json(
        {
          success: false,
          state: 'filtered',
          response: 'SHADOW could not process that request.',
          messageId: `msg_${Date.now()}`,
          createdAt: new Date().toISOString(),
          filtered: true,
          requiresHumanReview: false,
          evidenceTier: 'RESEARCH_NEEDED',
          handoff: resolveHandoff({ requiresHumanReview: false, topic: undefined }),
          error: 'Not found',
        },
        { status: 404 },
      );
    }
    const mappedError = jsonError(error);
    const status = mappedError.status;
    if (status === 403 || status === 404) {
      // F-155: as above, files only if already owed.
      await fileOwedDisclosureEscalationNow(atExit);
    }
    const payload = await mappedError.json().catch(() => ({ error: 'Request failed' })) as { error?: string };
    const state: ShadowResponseState = status >= 500 ? 'degraded' : 'filtered';
    return NextResponse.json(
      {
        success: false,
        state,
        response: status === 401
          ? 'Your session is no longer valid. Sign in again.'
          : status === 403
            ? 'You are not authorized to use this SHADOW scope.'
            : status >= 500
              ? DEGRADED_RESPONSE
              : 'SHADOW could not process that request.',
        messageId: `msg_${Date.now()}`,
        createdAt: new Date().toISOString(),
        filtered: state === 'filtered',
        requiresHumanReview: false,
        evidenceTier: 'RESEARCH_NEEDED',
        handoff: resolveHandoff({ requiresHumanReview: false, topic: undefined }),
        error: payload.error,
      },
      { status },
    );
  }
}
