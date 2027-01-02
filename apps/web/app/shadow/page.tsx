'use client';

import { Suspense, useEffect, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { readRoleSession, clearRoleSession } from '@/components/roleSession';
import RefusalStamp from '@/components/RefusalStamp';
import ShadowDisclosure from '@/components/ShadowDisclosure';
import ShadowFeedback from '@/components/ShadowFeedback';
import ShadowRememberedFacts from '@/components/ShadowRememberedFacts';
import ShadowStructuredProse from '@/components/shadowStructuredProse';
import { useRoomLook } from '@/components/look/roomLook';
import { useUnderTheBar } from '@/components/useUnderTheBar';
import {
  EVIDENCE_TIER_MEANINGS,
  EVIDENCE_TIER_ORDER,
  citationPopulationLines,
  type ShadowDisplayCitation,
} from '@/components/shadowEvidenceDisplay';
import { apiBase } from '@/lib/apiBase';
import { endThisSessionWithOutcome, leaveForLogin, SIGN_OUT_WORDS, type SignOutOutcome } from '@/src/lib/signOut';
import { fetchAllResearchRequirements } from '@/client/researchRequirementsList';
import {
  buildShadowChatRequest,
  deleteOwnedShadowSession,
  fetchOwnShadowDataExport,
  fetchOwnShadowDeletionRequest,
  requestOwnShadowDeletion,
  type OwnShadowDeletionRequest,
  listOwnedShadowSessions,
  loadOwnedShadowSessionMessages,
  mapStoredShadowMessage,
  normalizeShadowSessionTitle,
  renameOwnedShadowSession,
  ShadowSessionsRequestError,
  type OwnedShadowConversation,
  type ShadowEvidenceBadgeKind,
  type StoredShadowConversationMessage,
} from '@/client/shadowSessions';
import { formatGymClock24, formatGymDateShort } from '@/src/lib/gymTime';
import { roleWords } from '@/src/shared/roleWords';
import { researchQuestionKey } from '@/src/shared/researchQuestionKey';
import { PAIN_REPORT_HREF } from '@/src/shared/painReportLink';
import {
  SHADOW_MESSAGE_TOO_LONG_RESPONSE,
  isShadowMessageTooLong,
} from '@/src/shared/shadowChatLimits';
import s from './RingCorner.module.css';

// How much verified evidence actually backed a response -- drives the
// message background darkness (bigger shadow = more evidenced). Independent
// of ShadowResponseState (ok/filtered/degraded/queued): a response can be
// state 'ok' and still be EXPERIMENTAL/RESEARCH_NEEDED if nothing concrete
// was cited.
type ShadowEvidenceTier = 'PROVEN' | 'EMERGING' | 'EXPERIMENTAL' | 'RESEARCH_NEEDED';

interface ShadowUnlockHint {
  featureKey: string;
  unlocked: boolean;
  progress: number;
  closeToUnlocking: boolean;
}

interface ShadowMessage {
  id: string;
  type: 'user' | 'shadow';
  text: string;
  timestamp: string;
  tier?: 'quick_round' | 'heavy_bag';
  profileTier?: 'bronze' | 'silver' | 'gold';
  modelUsed?: string;
  isAsync?: boolean;
  jobId?: string;
  feedbackSent?: boolean;
  feedbackEligible?: boolean;
  state?: ShadowResponseState;
  evidenceTier?: ShadowEvidenceTier;
  // The other cited sources' grades, below the headline ("Also cites").
  evidenceAlsoCites?: ShadowEvidenceTier[];
  // Which badge, if any: see ShadowEvidenceBadgeKind.
  evidenceBadge?: ShadowEvidenceBadgeKind;
  evidenceNotice?: string;
  researchFiled?: boolean;
  handoff?: string;
  // "Tell my coach" under the hand-over. Live only: it is not saved with the
  // message, so a reopened chat does not show it.
  offerPainReport?: boolean;
  citations?: ShadowDisplayCitation[];
}

interface ShadowAIResult {
  success: boolean;
  state: ShadowResponseState;
  response: string;
  messageId: string;
  conversationId?: string;
  tier?: 'quick_round' | 'heavy_bag';
  sessionType?: string;
  profileTier?: 'bronze' | 'silver' | 'gold';
  modelUsed?: string;
  async?: boolean;
  jobId?: string;
  error?: string;
  evidenceTier?: ShadowEvidenceTier;
  // The other cited sources' grades, below the headline ("Also cites").
  evidenceAlsoCites?: ShadowEvidenceTier[];
  evidenceSourceGraded?: boolean;
  evidenceNotice?: string;
  researchFiled?: boolean;
  handoff?: string;
  offerPainReport?: boolean;
  citations?: ShadowDisplayCitation[];
  unlockHints?: ShadowUnlockHint[];
}

// A response that never actually reached the server (network failure,
// timed-out job poll, etc.) has no real evidence to grade -- always render
// it as the flattest/least-shadowed tier rather than defaulting to blank.
const NO_SERVER_EVIDENCE_TIER: ShadowEvidenceTier = 'RESEARCH_NEEDED';
// The key a chat that has no saved session yet keeps its typed words under.
const NEW_CHAT_DRAFT_KEY = '\u0000new-chat';

// Darkest (most evidenced) to lightest (least evidenced) -- "the bigger the
// shadow, the more authentic the message."
const EVIDENCE_TIER_STYLES: Record<ShadowEvidenceTier, string> = {
  PROVEN: 'border border-[color:var(--brass-800)] bg-[var(--hide-900)] text-[color:var(--bone-100)]',
  EMERGING: 'border border-[color:var(--brass-900)] bg-[var(--hide-800)] text-[color:var(--bone-200)]',
  EXPERIMENTAL: 'border border-[color:var(--brass-900)] bg-[var(--hide-700)] text-[color:var(--bone-300)]',
  RESEARCH_NEEDED: 'border border-[color:var(--brass-800)] bg-[var(--hide-600)] text-[color:var(--bone-300)]',
};

// The new look draws every answer on the same pale card, and says the same thing with the shadow the card throws on the
// canvas: deepest for the most evidence, none at all for none. Only an answer that also names its grade in words throws
// one, so the shadow never claims something the card does not say (an ungraded, withheld or waiting reply lies flat).
const EVIDENCE_TIER_SHADOWS: Record<ShadowEvidenceTier, string> = {
  PROVEN: s.proven,
  EMERGING: s.emerging,
  EXPERIMENTAL: s.experimental,
  RESEARCH_NEEDED: s.flat,
};

function getEvidenceTierLabel(tier: ShadowEvidenceTier): string {
  const labels: Record<ShadowEvidenceTier, string> = {
    PROVEN: 'Proven',
    EMERGING: 'Emerging',
    EXPERIMENTAL: 'Experimental',
    RESEARCH_NEEDED: 'Research Needed',
  };
  return labels[tier];
}

// The "Also cites" grades from a server payload: known grades only, and no
// line at all when there are none.
function alsoCitedFrom(value: unknown): ShadowEvidenceTier[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const tiers = value.filter((tier): tier is ShadowEvidenceTier => (EVIDENCE_TIER_ORDER as readonly unknown[]).includes(tier));
  return tiers.length > 0 ? tiers : undefined;
}

type ShadowResponseState = 'ok' | 'filtered' | 'degraded' | 'queued';

class ShadowApiError extends Error {
  constructor(
    readonly status: number,
    readonly safeMessage: string,
    /** Who to go to, where the server said so with its refusal. */
    readonly handoff?: string,
    /** The server's own-pain finding, sent with its refusal: see ShadowMessage. */
    readonly offerPainReport?: boolean,
  ) {
    super(safeMessage);
    this.name = 'ShadowApiError';
  }
}

// Must stay aligned with requireRole on chat / sessions / jobs / feedback.
// A role outside this set can still pass the page-level auth check; the UI
// must not offer a live composer that can only 403 and used to force logout.
const SHADOW_CHAT_ROLES = new Set([
  'admin',
  'coach',
  'athlete',
  'parent',
  'organization_admin',
  'staff',
  'volunteer',
  'platform_owner',
]);

/* RESEARCH FILING ON AN UNANSWERED REPLY (issue #1466).
 *
 * A reply with no verified Library evidence files nothing on its own: the chat
 * route writes no research requirement. A coach or org admin decides which of
 * these become research, through the existing create on
 * /api/pilot/shadow/research-requirements (staff only there). The same
 * question filed twice reaches the same row: the route upserts on
 * (org, event, entity type, entity id), and the entity id is the question as
 * normalized below (N6-01-Q1 A).
 *
 * The line states only what was read. Nobody else sees it: a member cannot
 * read a coach-filed row, so "not filed" would be a guess for them. */
const RESEARCH_FILING_EVENT = 'shadow_unanswered_question';
const RESEARCH_FILING_ENTITY = 'shadow_question';
const RESEARCH_FILING_ROLES = new Set(['coach', 'admin', 'organization_admin']);

/* The key names the athlete when the conversation is about one (Codex P1 on
   #1509): the row is filed with that athlete as its subject, so the athlete
   and their parents read it (OD-2026-10-06-010) and coaches reach it by the
   athlete, and the same question about another child is its own row. */
function researchKeyForQuestion(question: string, athleteId?: string | null): string {
  // The server's own function (src/shared/researchQuestionKey.ts), so the
  // button and the auto-filing of one question reach one row, and two long
  // questions that begin alike reach two.
  return researchQuestionKey(question, athleteId);
}

interface ResearchFiling {
  id: number;
  status: 'open' | 'resolved' | null;
}

interface ResearchRequirementListRow {
  research_requirement_id: number;
  source_event_name: string;
  source_entity_type: string;
  source_entity_id: string;
  status: 'open' | 'resolved';
}

/**
 * Only 401 means the HttpOnly session is gone. A 403 is "not allowed for
 * this action/role", not "signed out". Treating them alike forced logout
 * mid-conversation (e.g. platform_owner thumbs-up before feedback parity).
 */
function isSessionDeathStatus(status: number): boolean {
  return status === 401;
}

function createMessageId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `m-${crypto.randomUUID()}`;
  }
  return `m-${Date.now()}`;
}

interface ShadowJobStatusResult {
  jobId: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
  safetyStatus: 'pending' | 'passed' | 'filtered' | 'not_applicable';
  output?: Record<string, unknown> | null;
  error?: string | null;
}

async function fetchShadowAI(
  rawQuestion: string,
  heavyBagMode: boolean,
  apiBaseUrl: string,
  conversationId?: string,
  athleteId?: string,
  preferAsync = false,
  tierChoiceShown = false,
): Promise<ShadowAIResult> {
  const res = await fetch(`${apiBaseUrl}/api/pilot/shadow/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(buildShadowChatRequest({
      message: rawQuestion,
      heavyBagMode,
      conversationId,
      athleteId,
      preferAsync,
      tierChoiceShown,
    })),
  });
  const payload = await res.json().catch(() => null) as ShadowAIResult | null;
  if (!res.ok) {
    throw new ShadowApiError(
      res.status,
      payload?.response || payload?.error || 'SHADOW could not process that request.',
      payload?.handoff,
      payload?.offerPainReport,
    );
  }
  if (!payload?.state) {
    throw new ShadowApiError(502, 'SHADOW returned an invalid response. No guidance was displayed.');
  }
  return payload;
}

async function fetchShadowJobStatus(jobId: string, apiBaseUrl: string): Promise<ShadowJobStatusResult | null> {
  const response = await fetch(`${apiBaseUrl}/api/pilot/shadow/jobs/${jobId}`, {
    method: 'GET',
    credentials: 'include',
  });

  if (!response.ok) {
    if (isSessionDeathStatus(response.status)) {
      throw new ShadowApiError(response.status, 'Your session is no longer valid. Sign in again.');
    }
    if (response.status === 403) {
      throw new ShadowApiError(response.status, 'SHADOW could not verify that job for this account.');
    }
    return null;
  }

  return response.json() as Promise<ShadowJobStatusResult>;
}

/**
 * `comment` is optional here because it is optional on the route: POST
 * /api/pilot/shadow/feedback requires `helpful` and a durable `message_id`,
 * and nothing else. The reason requirement this page used to enforce lived
 * only in the browser, so saying "yes, this helped" cost a paragraph of
 * writing that the answer did not need.
 *
 * `outcome_signal` is deliberately NOT sent. The route derives it from
 * `helpful` and the human review queue's SQL filters on that exact derived
 * vocabulary -- a client-supplied value outside it would strand the row as
 * permanently unapprovable.
 */
async function submitFeedback(
  messageId: string,
  helpful: boolean,
  comment: string | undefined,
  apiBaseUrl: string,
): Promise<void> {
  const response = await fetch(`${apiBaseUrl}/api/pilot/shadow/feedback`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      helpful,
      message_id: messageId,
      ...(comment ? { comment } : {}),
    }),
  });
  if (!response.ok) {
    throw new ShadowApiError(response.status, 'Feedback was not saved. You can try again.');
  }
}

function formatTimestamp() {
  return formatGymClock24(new Date(), { seconds: true }) ?? '';
}

// Entry hints from the launching page's query string (ShadowChatButton sends
// ?context=...&subject=...). Display-only: they shape the heading, welcome
// line, and the "Context:" caption -- authorization never reads them, and the
// server-authoritative mode from the capabilities API is unaffected. Bounded
// and stripped of control characters because they render verbatim in headers.
function sanitizeEntryParam(value: string | null): string {
  if (!value) return '';
  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

// Omega is the cross-organization platform tier. It is deliberately not an
// alias for 'master': it reads operational signal across organizations but
// never organization-private athlete records, so it states that scope plainly
// rather than presenting as an organization admin with a wider reach.
type ShadowChatMode = 'omega' | 'master' | 'scoped';

// The room's voice is SHADOW OBSERVED / COACH DECIDES -- spare and exact. The
// welcome states the mode and its scope; it does not introduce itself in the
// first person or read out a menu of things to ask. The scope sentence is the
// same scopeSummary the header prints, so the two can never drift apart.
function buildWelcomeMessage(mode: ShadowChatMode, role: string, context: string, subject: string) {
  if (mode === 'scoped' && isFamilyFacingRole(role)) {
    return FAMILY_SHADOW_WELCOME;
  }
  const { heading, scopeSummary } = buildHeading(mode, subject);
  // Staff open with the page heading (AS-13 CS-16b): no role code, and no
  // "Scout" -- what that word names is not ruled, so it is not repeated here.
  const opening = mode === 'omega'
    ? 'OMEGA ONLINE.'
    : mode === 'master'
      ? 'ARCHITECT ONLINE.'
      : `${heading}.`;
  const base = `${opening} ${scopeSummary}`;
  return context ? `${base} Entered from ${context}.` : base;
}

// What an athlete or a parent reads at the top of this room. The staff header
// (mode names, "Role-scoped view", the Scope / Authority Boundary strip and the
// Context caption with the page path they came from) is system wording, not
// theirs: F-053 saw an athlete read "AUTHORITY BOUNDARY" and "CONTEXT: ATHLETE
// WORKSPACE /ATHLETE/DASHBOARD" above a question about their jab. One sentence
// instead, and staff keep what they have.
const FAMILY_SHADOW_SENTENCE = 'Ask a question about your training: SHADOW explains, and your coach makes the call.';
// The first bubble. The sentence above is already under the heading, so this
// is only the invitation.
const FAMILY_SHADOW_WELCOME = 'What would you like to ask?';

function isFamilyFacingRole(role: string): boolean {
  const normalized = role.trim().toLowerCase();
  return normalized === 'athlete' || normalized === 'parent';
}

function buildHeading(mode: ShadowChatMode, subject: string) {
  if (mode === 'omega') {
    return { heading: 'OMEGA', intro: 'Cross-organization operational and aggregate intelligence.', scopeSummary: 'Platform tier. No organization-private athlete records.' };
  }
  if (mode === 'master') {
    // The eyebrow above this h1 has always read "Architect" while the h1 read
    // "MASTER SHADOW" -- two names for one mode, and the second is the Master
    // vocabulary this room forbids. The mode label is the name.
    return { heading: 'ARCHITECT', intro: 'Organizational intelligence, doctrine, and learning oversight.', scopeSummary: 'Organizational layer. Doctrine, evidence gaps, and learning oversight.' };
  }
  if (subject) {
    return { heading: `${subject.toUpperCase()} SHADOW`, intro: `Subject-specific learning scope for ${subject}.`, scopeSummary: `Subject scope: ${subject}.` };
  }
  return { heading: 'SHADOW', intro: 'Scoped role-aware SHADOW conversation.', scopeSummary: 'Role-scoped view.' };
}

// Scout / Architect / Omega -- the three labels this room is allowed to show.
// No definite article, and never "Master".
/* A saved session's type in words, never its stored code (UXB-21). These are
   the room's own names for its session kinds. PROPOSED. */
const SESSION_TYPE_WORDS: Readonly<Record<string, string>> = {
  quick_round: 'Quick Round',
  heavy_bag: 'Heavy Bag',
  film_study: 'Film Study',
  scout_report: 'Scout Report',
  board_summary: 'Board Summary',
  recovery_round: 'Recovery Round',
};

function sessionTypeWords(sessionType: string): string {
  return SESSION_TYPE_WORDS[sessionType] ?? 'Session';
}

/* A response that is not a plain answer, in words (UXB-21). PROPOSED. */
function responseStateWords(state: string): string {
  if (state === 'filtered') return 'Not answered';
  if (state === 'queued') return 'Waiting for an answer';
  return 'SHADOW could not answer';
}

/* No answer was given, and there is a person to go to instead. */
function sendsToAPerson(msg: ShadowMessage): boolean {
  return (msg.state === 'filtered' || msg.state === 'degraded') && Boolean(msg.handoff);
}

/* Then the person comes before the words that say so. Every such reply, not only one about danger: a difference only
   danger could make would tell whoever sits beside the child (chat/route.ts). The line that sends them to emergency
   services stays on top; it is known by its first words, as in shadowDisclosure.ts. */
function personComesFirst(msg: ShadowMessage): boolean {
  return sendsToAPerson(msg) && !msg.text.startsWith('Potential emergency');
}

function getModeHeadingLabel(mode: ShadowChatMode): string {
  if (mode === 'omega') return 'Omega';
  return mode === 'master' ? 'Architect' : 'Scout';
}

function getProfileTierLabel(profileTier?: ShadowMessage['profileTier']): string {
  if (!profileTier) {
    return '';
  }

  // Law 3: the tier is carried by its uppercase word, not by a medal emoji
  // that vanishes in greyscale packets and screen readers alike.
  const tierLabel = profileTier.charAt(0).toUpperCase() + profileTier.slice(1);
  return ` · Tier: ${tierLabel}`;
}

/** What a Heavy Bag answer says when the page stopped watching for it. */
const STILL_PROCESSING_TEXT = 'Still processing. This page stopped checking, but the job continues -- a Heavy Bag answer will be added to this conversation when it completes (reopen the session to see it), and reports appear under Scout Reports.';

/** How long a page watches for a queued answer: 30 reads 2s apart, then 45 reads
 *  10s apart (about 8.5 minutes), for a fresh question and a reopened one alike. */
const QUEUED_ANSWER_POLL_PHASES = [
  { attempts: 30, intervalMs: 2_000 },
  { attempts: 45, intervalMs: 10_000 },
];

/** A stored conversation, as the page draws it. Each answer keeps the tier it
 *  was written under (its own sessionType); a row that names none falls back to
 *  the conversation's current type (21G-F2). */
function mapRestoredMessages(
  storedMessages: StoredShadowConversationMessage[],
  conversationSessionType: string,
): ShadowMessage[] {
  const conversationTier = conversationSessionType === 'heavy_bag'
    ? 'heavy_bag'
    : conversationSessionType === 'quick_round'
      ? 'quick_round'
      : undefined;
  return storedMessages.map((storedMessage) => {
    const mapped = mapStoredShadowMessage(storedMessage);
    return {
      ...mapped,
      tier: mapped.type === 'shadow'
        ? (storedMessage.sessionType == null ? conversationTier : mapped.tier)
        : undefined,
      // evidenceTier and handoff come from the stored row, so a reopened
      // conversation shows the grade the answer was given and keeps its
      // "Talk to someone about this" banner.
      evidenceTier: mapped.type === 'shadow' ? mapped.evidenceTier : undefined,
      evidenceAlsoCites: mapped.type === 'shadow' ? mapped.evidenceAlsoCites : undefined,
      evidenceBadge: mapped.type === 'shadow' ? mapped.evidenceBadge : undefined,
      handoff: mapped.type === 'shadow' ? mapped.handoff : undefined,
      citations: mapped.type === 'shadow' ? mapped.citations : undefined,
      // A live reply's facts, not stored with the message: a reopened
      // conversation shows neither the "No verified Library evidence" notice
      // nor "Passed to the gym administrator." (F-054). The research row it
      // describes exists regardless; the line is dropped here, on purpose.
      evidenceNotice: undefined,
      researchFiled: undefined,
    };
  });
}

/** A Heavy Bag conversation whose last stored message is the athlete's own
 *  question: the answer is still being written in the background. */
function isAnswerPending(sessionType: string, stored: StoredShadowConversationMessage[]): boolean {
  return sessionType === 'heavy_bag' && stored.length > 0 && stored[stored.length - 1]!.role === 'user';
}

/** New look: tells the sheet how much of the screen the box to write in and the phone's foot bar keep, so that nothing the keyboard is on stops
 *  behind it. Answers with that, and with all that stands from the end of the talk to the end of that box. */
function measureTheStool(corner: HTMLElement, stool: HTMLElement, log: HTMLElement | null): { stool: number; toTheEnd: number } {
  // Nothing, where the box has let go of the window.
  const keeps = window.getComputedStyle(stool).position === 'sticky' ? stool.offsetHeight : 0;
  corner.style.setProperty('--stool', `${keeps}px`);
  corner.style.setProperty('--foot', `${document.querySelector<HTMLElement>('.job-bar--phone')?.offsetHeight ?? 0}px`);
  corner.style.setProperty('--pad', `${parseFloat(window.getComputedStyle(document.documentElement).scrollPaddingBottom) || 0}px`);
  let toTheEnd = 0;
  for (let one = log?.nextElementSibling; one; one = one.nextElementSibling) {
    for (const part of one.contains(stool) ? [...one.children] : [one]) toTheEnd += (part as HTMLElement).offsetHeight + 16;
  }
  return { stool: keeps, toTheEnd };
}

function ShadowChatPageContent() {
  const router = useRouter();
  /* THE NEW LOOK is the corner between rounds (RingCorner.module.css): the same parts in the same order, dressed anew.
     `hang` picks a part's classes for the look this device wears; `paper` marks a sheet the room draws itself. */
  const newLook = useRoomLook('ringCorner') === 'new';
  const hang = (old: string, rebuilt: string, paper = false) => (newLook ? { className: rebuilt, ...(paper ? { 'data-paper': true } : {}) } : { className: old });
  // Running text, larger in the new look.
  const words = newLook ? ` ${s.words}` : '';
  const [corner, setCorner] = useState<HTMLElement | null>(null);
  useUnderTheBar(newLook ? corner : null);
  const [userRole, setUserRole] = useState<string>(() => (typeof window !== 'undefined' ? readRoleSession()?.role ?? '' : ''));
  const [authChecked, setAuthChecked] = useState(false);
  const [chatRoleAllowed, setChatRoleAllowed] = useState(true);
  const [capabilitiesLoaded, setCapabilitiesLoaded] = useState(false);
  /** The refusal screen's Logout: 'pending' while one is out, or why the last one did not end the session. */
  const [signOutState, setSignOutState] = useState<'pending' | Exclude<SignOutOutcome, 'done'> | null>(null);
  const [mode, setMode] = useState<ShadowChatMode>('scoped');
  // These were hardcoded '' for the page's whole life, which made the
  // subject-scoped heading, welcome text, and Context caption unreachable
  // from all 17 launch points that send them (the Suspense wrapper below
  // existed for exactly this useSearchParams call and was never used).
  const entryParams = useSearchParams();
  const context = sanitizeEntryParam(entryParams.get('context'));
  const subject = sanitizeEntryParam(entryParams.get('subject'));
  // Plain words, never the raw role (F-122: "ROLE: PLATFORM_OWNER"). The
  // welcome line keeps its capitals; isFamilyFacingRole lowercases what it gets.
  const roleLabel = (roleWords(userRole) || 'Guest').toUpperCase();
  const built = buildHeading(mode, subject);
  const familyFacing = mode === 'scoped' && isFamilyFacingRole(userRole);
  const { heading, scopeSummary } = built;
  const intro = familyFacing ? FAMILY_SHADOW_SENTENCE : built.intro;
  const [messages, setMessages] = useState<ShadowMessage[]>([
    {
      id: '0',
      type: 'shadow',
      text: buildWelcomeMessage(mode, roleLabel, context, subject),
      timestamp: formatTimestamp(),
    },
  ]);
  const [userInput, setUserInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [heavyBagMode, setHeavyBagMode] = useState(false);
  const [backgroundHeavyBag, setBackgroundHeavyBag] = useState(false);
  const [allowedSessionTypes, setAllowedSessionTypes] = useState<string[]>(['quick_round']);
  const [conversationId, setConversationId] = useState<string>();
  const [conversationAthleteId, setConversationAthleteId] = useState<string>();
  const [unlockHints, setUnlockHints] = useState<ShadowUnlockHint[]>([]);
  const [modelStatus, setModelStatus] = useState<Record<string, { displayName: string; available: boolean; tier: string }>>({});
  const [savedSessions, setSavedSessions] = useState<OwnedShadowConversation[]>([]);
  /* The self-service export. GET /api/pilot/shadow/data has existed since the
     SHADOW runtime slice and nothing called it, so the only way anyone got
     their own conversation history out of this platform was to ask an admin
     to run a query. One flag, not a busy id: there is one export and it is
     the whole account's. */
  const [exportBusy, setExportBusy] = useState(false);

  /* The deletion request, and where it stands.
     POST /api/pilot/shadow/data has filed these since the SHADOW runtime
     slice and answered `fulfillment: 'manual_review_required'` while nothing
     anywhere surfaced one to a reviewer. It reaches the compliance center's
     queue now, which is what makes the control below honest rather than a
     promise the platform could not keep.

     Three states, not two: a request that could not be READ must never render
     as "you have not asked". A person told that files a second one, and the
     server's idempotency check absorbs the duplicate but not the confusion. */
  const [deletionRequest, setDeletionRequest] = useState<OwnShadowDeletionRequest | null>(null);
  const [deletionState, setDeletionState] = useState<'loading' | 'loaded' | 'unavailable'>('loading');
  const [deletionBusy, setDeletionBusy] = useState(false);
  const [deletionArmed, setDeletionArmed] = useState(false);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [restoringSessionId, setRestoringSessionId] = useState<string>();
  const [sessionNotice, setSessionNotice] = useState<string>();
  // Kept apart from sessionNotice, which "New chat" and every other action
  // clears: once the notice went, a failed list read was left saying "No
  // saved sessions yet." (#991 class, Lane 14 batch 8 C7).
  const [sessionsListUnavailable, setSessionsListUnavailable] = useState(false);
  const [renamingSessionId, setRenamingSessionId] = useState<string>();
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string>();
  const [sessionActionBusyId, setSessionActionBusyId] = useState<string>();
  const [feedbackSubmitting, setFeedbackSubmitting] = useState<Record<string, boolean>>({});
  const [feedbackErrors, setFeedbackErrors] = useState<Record<string, string>>({});
  const messagesEndRef = useRef<HTMLDivElement>(null);
  // New look: the talk runs down the page and the box to write in stays in reach under it.
  const logRef = useRef<HTMLDivElement>(null);
  const stoolRef = useRef<HTMLDivElement>(null);
  const lastSaidRef = useRef('');
  const pageLoadedRef = useRef('');
  const inUseRef = useRef(false);
  const restoreAbortRef = useRef<AbortController | null>(null);
  const restoreRequestIdRef = useRef(0);
  // Words typed in a chat stay with that chat (kept in this page's memory only). The box and the open
  // chat as of the last render, for a restore that lands after the person typed on.
  const draftsRef = useRef<Map<string, string>>(new Map());
  const userInputRef = useRef('');
  const openChatRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    userInputRef.current = userInput;
    openChatRef.current = conversationId;
  });
  // The reopened-pending watch (21G-F1) runs while this holds the id it was
  // started with; a new chat, another restore, a send or leaving the page
  // changes it and the watch ends.
  const pendingWatchRef = useRef(0);
  useEffect(() => () => { pendingWatchRef.current += 1; }, []);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      const localSession = readRoleSession();
      if (localSession?.role) {
        if (!cancelled) {
          setUserRole(localSession.role);
        }
      }

      try {
        const response = await fetch(`${apiBase()}/api/pilot/auth/session`, {
          method: 'POST',
          credentials: 'include',
        });

        if (!response.ok) {
          if (!cancelled) {
            clearRoleSession();
            setAuthChecked(true);
            router.replace('/login');
          }
          return;
        }

        const payload = (await response.json().catch(() => ({ authenticated: false }))) as {
          authenticated?: boolean;
          role?: string;
        };

        if (!payload.authenticated) {
          if (!cancelled) {
            clearRoleSession();
            setAuthChecked(true);
            router.replace('/login');
          }
          return;
        }

        if (!cancelled) {
          const role = payload.role || '';
          setUserRole(role);
          // Do not force logout for an authenticated but non-chat role (e.g. board).
          // Show a static denial instead of a composer that can only 403.
          setChatRoleAllowed(!role || SHADOW_CHAT_ROLES.has(role));
          setAuthChecked(true);
        }
      } catch {
        if (!cancelled) {
          clearRoleSession();
          setAuthChecked(true);
          router.replace('/login');
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [router]);

  /* chatRoleAllowed, not just authChecked: the capabilities endpoint answers
     with the names of this platform's authority model -- crossOrganizationRead,
     canAccessProtectedHealthInformation, canReviewChatSafetyTelemetry, and the
     tier in `mode`. A denied role is shown none of it (the refusal below
     returns before any of this renders) but was still SENT all of it, on a
     request this page made on its behalf. The route now refuses that role too;
     this stops the page asking on the one path where the answer can only be a
     refusal. */
  useEffect(() => {
    if (!authChecked || !chatRoleAllowed) return;
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/shadow/capabilities`, {
          credentials: 'include',
        });
        if (!response.ok) {
          if (!cancelled) {
            setMode('scoped');
            setMessages([{
              id: '0',
              type: 'shadow',
              text: buildWelcomeMessage('scoped', (roleWords(userRole) || 'Guest').toUpperCase(), context, subject),
              timestamp: formatTimestamp(),
            }]);
            setCapabilitiesLoaded(true);
          }
          return;
        }
        const payload = await response.json() as {
          capabilities?: { allowedSessionTypes?: unknown; mode?: unknown };
        };
        const sessionTypes = Array.isArray(payload.capabilities?.allowedSessionTypes)
          ? payload.capabilities.allowedSessionTypes.filter(
            (value): value is string => typeof value === 'string',
          )
          : ['quick_round'];
        if (!cancelled) {
          // Omega must be recognized explicitly. Falling through to 'scoped'
          // would silently strip the platform tier of affordances it holds.
          const rawMode = payload.capabilities?.mode;
          const serverMode: ShadowChatMode = rawMode === 'omega'
            ? 'omega'
            : rawMode === 'master'
              ? 'master'
              : 'scoped';
          setMode(serverMode);
          setAllowedSessionTypes(sessionTypes);
          if (!sessionTypes.includes('heavy_bag')) setHeavyBagMode(false);
          setMessages([{
            id: '0',
            type: 'shadow',
            text: buildWelcomeMessage(serverMode, (roleWords(userRole) || 'Guest').toUpperCase(), context, subject),
            timestamp: formatTimestamp(),
          }]);
          setCapabilitiesLoaded(true);
        }
      } catch {
        if (!cancelled) {
          setMode('scoped');
          setAllowedSessionTypes(['quick_round']);
          setHeavyBagMode(false);
          setMessages([{
            id: '0',
            type: 'shadow',
            text: buildWelcomeMessage('scoped', (roleWords(userRole) || 'Guest').toUpperCase(), '', ''),
            timestamp: formatTimestamp(),
          }]);
          setCapabilitiesLoaded(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authChecked, chatRoleAllowed, userRole, context, subject]);

  useEffect(() => {
    if (!capabilitiesLoaded || !allowedSessionTypes.includes('heavy_bag')) return;
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/shadow/models`, { credentials: 'include' });
        if (!response.ok) return;
        const payload = await response.json() as {
          models?: Record<string, { displayName: string; available: boolean; tier: string }>;
        };
        if (!cancelled && payload.models) {
          setModelStatus(payload.models);
        }
      } catch {
        // Model status is purely informational -- a failed fetch just means
        // the panel stays empty, nothing else in the page depends on it.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [capabilitiesLoaded, allowedSessionTypes]);

  /* Same reason as the effect above, and belt-and-braces with it: capabilities
     never load on the deny path now, so this could not fire anyway -- but a
     refusal screen must not depend on an upstream flag staying false to keep
     from listing somebody's conversations. */
  useEffect(() => {
    if (!capabilitiesLoaded || !chatRoleAllowed) return;
    const controller = new AbortController();

    void fetchOwnShadowDeletionRequest(apiBase(), controller.signal)
      .then((item) => {
        if (controller.signal.aborted) return;
        setDeletionRequest(item);
        setDeletionState('loaded');
      })
      .catch(() => {
        // Deliberately NOT 'loaded'. A failed check is not "you have no
        // request", and it is not worth its own banner either -- the control
        // below simply declines to claim anything either way.
        if (!controller.signal.aborted) setDeletionState('unavailable');
      });

    void listOwnedShadowSessions(apiBase(), controller.signal)
      .then((sessions) => {
        if (!controller.signal.aborted) {
          setSavedSessions(sessions);
          setSessionsListUnavailable(false);
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (
          error instanceof ShadowSessionsRequestError
          && isSessionDeathStatus(error.status)
        ) {
          clearRoleSession();
          router.replace('/login');
          return;
        }
        setSessionNotice(
          error instanceof ShadowSessionsRequestError && error.status === 403
            ? 'Saved sessions are not available for this role. You can still try a new chat if your role is allowed.'
            : 'Saved sessions are temporarily unavailable. You can still start a new chat.',
        );
        setSessionsListUnavailable(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setSessionsLoading(false);
        }
      });

    return () => controller.abort();
  }, [capabilitiesLoaded, chatRoleAllowed, router]);

  useEffect(() => () => {
    restoreRequestIdRef.current += 1;
    restoreAbortRef.current?.abort();
  }, []);

  /* New look. An answer that hands somebody over to a person, or that was not given, is the one thing on this page that must
     be seen when it comes: then the box to write in lets go of the window (RingCorner.module.css, .letGo) and the page goes
     to THAT part of the card, if the whole card does not fit. Where a person stands in for an answer, it goes to the top
     of the card. */
  const lastSaid = messages[messages.length - 1];
  const turnedAway = newLook && lastSaid?.type === 'shadow' && (Boolean(lastSaid.handoff) || lastSaid.state === 'filtered' || lastSaid.state === 'degraded');
  const toTheTop = lastSaid ? sendsToAPerson(lastSaid) : false;
  const turnedAwayRef = useRef(false);
  const bringIntoSightRef = useRef(() => {});
  useEffect(() => {
    turnedAwayRef.current = turnedAway;
    bringIntoSightRef.current = () => {
      const row = messagesEndRef.current?.previousElementSibling as HTMLElement | null | undefined;
      const stool = stoolRef.current;
      if (!corner || !stool || !row) return;
      const kept = measureTheStool(corner, stool, logRef.current);
      const px = (name: string) => window.getComputedStyle(corner).getPropertyValue(name).trim();
      // The app's bar as it stands now for a hand-over, which is brought back into sight when that changes; else at its tallest.
      const bar = parseFloat((turnedAway && px('--bar-now')) || px('--bar')) || 0;
      const high = (window.visualViewport?.height ?? window.innerHeight) - bar - (parseFloat(px('--foot')) || 0) - 28;
      const behavior = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
      const spare = high - row.offsetHeight;
      const part = [...row.querySelectorAll<HTMLElement>(`.${s.turned}`)].pop();
      if (turnedAway && !toTheTop && part && spare < 0) {
        part.scrollIntoView({ behavior, block: part.offsetHeight <= high ? 'end' : 'start' });
        return;
      }
      // Whole if it fits, with the choice of how deep to go under it where there is room for both; and if not from its
      // first line, so nobody has to go back up to where an answer starts.
      corner.style.setProperty('--clear', `${spare >= kept.toTheEnd ? kept.toTheEnd : kept.stool}px`);
      row.scrollIntoView({ behavior, block: spare >= kept.stool ? 'nearest' : 'start' });
    };
  });

  useEffect(() => {
    const said = lastSaid ? `${messages.length} ${lastSaid.id} ${lastSaid.state} ${lastSaid.handoff} ${lastSaid.text}` : '';
    if (!newLook) {
      const end = messagesEndRef.current;
      const card = end?.previousElementSibling as HTMLElement | null | undefined;
      const nothingNew = said === lastSaidRef.current;
      lastSaidRef.current = said;
      if (toTheTop && card) {
        // A rating changes this message and says nothing new: then the page stays where the reader is.
        if (nothingNew) return;
        // Clear of the app's bar, which stays over the top of this look and grows as the phone gets narrower.
        card.style.scrollMarginTop = `${(document.querySelector<HTMLElement>('header[data-session-bar]')?.offsetHeight ?? 0) + 14}px`;
        card.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else end?.scrollIntoView({ behavior: 'smooth' });
      return;
    }
    // A rating changes a message without saying anything new, and then the page stays where the reader is. The saved
    // chats arrive after the talk does and push it down a phone's screen: until somebody touches the page it is brought
    // back into sight.
    const loaded = `${sessionsLoading} ${deletionState}`;
    if (!corner || (said === lastSaidRef.current && (inUseRef.current || loaded === pageLoadedRef.current))) return;
    lastSaidRef.current = said;
    pageLoadedRef.current = loaded;
    inUseRef.current = false;
    bringIntoSightRef.current();
  }, [messages, lastSaid, toTheTop, newLook, corner, sessionsLoading, deletionState]);

  useEffect(() => {
    if (!newLook || !corner) return undefined;
    const inUse = () => { inUseRef.current = true; };
    const signs = ['pointerdown', 'keydown', 'wheel', 'touchmove'] as const;
    signs.forEach((sign) => window.addEventListener(sign, inUse, { passive: true }));
    /* A hand-over stays in sight while the page settles round it: the app's bar slides away or comes back, a line comes in
       above it, a phone's keyboard goes. Not once the reader has moved: then the page is theirs. */
    const again = () => { if (turnedAwayRef.current && !inUseRef.current) bringIntoSightRef.current(); };
    const bar = new MutationObserver(again);
    bar.observe(document.documentElement, { attributes: true, attributeFilter: ['data-bar-away'] });
    const grown = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(again);
    grown?.observe(corner);
    if (logRef.current) grown?.observe(logRef.current);
    window.addEventListener('resize', again);
    window.visualViewport?.addEventListener('resize', again);
    return () => {
      signs.forEach((sign) => window.removeEventListener(sign, inUse));
      bar.disconnect();
      grown?.disconnect();
      window.removeEventListener('resize', again);
      window.visualViewport?.removeEventListener('resize', again);
    };
  }, [newLook, corner]);

  useEffect(() => {
    const stool = stoolRef.current;
    if (!newLook || !corner || !stool || typeof ResizeObserver === 'undefined') return undefined;
    const watch = new ResizeObserver(() => measureTheStool(corner, stool, null));
    watch.observe(stool);
    // The bar along a phone's foot comes when the app knows who is signed in, and the page grows by it.
    watch.observe(document.body);
    return () => watch.disconnect();
  }, [newLook, corner]);

  const mayFileResearch = RESEARCH_FILING_ROLES.has(userRole);
  const [researchFilings, setResearchFilings] = useState<Record<string, ResearchFiling>>({});
  const [researchFilingsRead, setResearchFilingsRead] = useState<'idle' | 'loaded' | 'failed'>('idle');
  const [researchFilingBusy, setResearchFilingBusy] = useState<string | null>(null);
  const [researchFilingError, setResearchFilingError] = useState<Record<string, string>>({});
  /* Filings this page made. A list read that started before a filing can
     land after it; these are laid over every read so a filed question never
     flips back to "Not filed" (R2 #1). */
  const filedThisSession = useRef<Record<string, ResearchFiling>>({});
  const unansweredReplies = messages.filter((msg) => msg.type === 'shadow' && msg.evidenceNotice === 'NO_VERIFIED_EVIDENCE').length;

  async function readResearchFilings(): Promise<Record<string, ResearchFiling>> {
    // Every page: a question filed long ago is still filed.
    const rows = await fetchAllResearchRequirements<ResearchRequirementListRow>();
    const filed: Record<string, ResearchFiling> = {};
    for (const row of rows) {
      if (row.source_event_name === RESEARCH_FILING_EVENT && row.source_entity_type === RESEARCH_FILING_ENTITY) {
        filed[row.source_entity_id] = { id: row.research_requirement_id, status: row.status };
      }
    }
    return filed;
  }

  // Read again whenever another unanswered reply arrives: another coach may
  // have filed that question since the last read (R1 #3).
  useEffect(() => {
    if (!mayFileResearch || unansweredReplies === 0) return;
    let cancelled = false;
    void readResearchFilings()
      .then((filed) => {
        if (cancelled) return;
        setResearchFilings({ ...filedThisSession.current, ...filed });
        setResearchFilingsRead('loaded');
      })
      .catch(() => {
        if (!cancelled) setResearchFilingsRead('failed');
      });
    return () => {
      cancelled = true;
    };
  }, [mayFileResearch, unansweredReplies]);

  async function fileAsResearch(question: string) {
    const athleteId = conversationAthleteId ?? null;
    const key = researchKeyForQuestion(question, athleteId);
    if (!key || researchFilingBusy === key) return;
    setResearchFilingBusy(key);
    setResearchFilingError((current) => ({ ...current, [key]: '' }));
    try {
      const response = await fetch(`${apiBase()}/api/pilot/shadow/research-requirements`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create',
          source_event_name: RESEARCH_FILING_EVENT,
          source_entity_type: RESEARCH_FILING_ENTITY,
          source_entity_id: key,
          ...(athleteId ? { subject_id: athleteId } : {}),
          research_requirement: question.trim().slice(0, 2000),
          knowledge_gap: 'No verified Library evidence matched this question in SHADOW.',
          source_status: 'weak',
          source_confidence_tier: 'INSUFFICIENT',
          source_verification_state: 'unverified',
          metadata: { asked_in: 'shadow' },
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as { research_requirement_id?: number; error?: string };
      if (!response.ok || typeof payload.research_requirement_id !== 'number') {
        throw new Error(payload.error || `Could not file it as research (${response.status}).`);
      }
      const filedId = payload.research_requirement_id;
      // The stored row decides the status: a question filed before may
      // already be resolved, and the upsert returns that row unchanged.
      const filed = await readResearchFilings().catch(() => null);
      const entry = filed?.[key] ?? { id: filedId, status: null };
      filedThisSession.current = { ...filedThisSession.current, [key]: entry };
      setResearchFilings((current) => ({
        ...current,
        ...(filed ?? {}),
        ...filedThisSession.current,
      }));
    } catch (error) {
      setResearchFilingError((current) => ({
        ...current,
        [key]: error instanceof Error ? error.message : 'Could not file it as research.',
      }));
    } finally {
      setResearchFilingBusy(null);
    }
  }

  // By position, not by id: the question is the user message just before
  // this reply in the transcript.
  function questionBefore(index: number): string {
    for (let i = index - 1; i >= 0; i -= 1) {
      if (messages[i].type === 'user') return messages[i].text;
    }
    return '';
  }

  function addMessage(type: 'user' | 'shadow', text: string, meta?: Partial<Pick<ShadowMessage, 'id' | 'tier' | 'profileTier' | 'modelUsed' | 'isAsync' | 'jobId' | 'state' | 'feedbackEligible' | 'evidenceTier' | 'evidenceAlsoCites' | 'evidenceBadge' | 'evidenceNotice' | 'researchFiled' | 'handoff' | 'offerPainReport' | 'citations'>>) {
    const newMessage: ShadowMessage = {
      id: createMessageId(),
      type,
      text,
      timestamp: formatTimestamp(),
      ...meta,
    };
    setMessages((prev) => [...prev, newMessage]);
  }

  function welcomeMessage(): ShadowMessage {
    return {
      id: '0',
      type: 'shadow',
      text: buildWelcomeMessage(mode, roleLabel, context, subject),
      timestamp: formatTimestamp(),
    };
  }

  function handleNewChat() {
    // The words typed in the open saved chat wait for it; going back to that chat brings them back.
    // A new chat has its own words too: from a saved chat they come back, and from a new chat the
    // box is emptied as it always was and nothing is kept for it.
    let newChatWords = '';
    if (conversationId) {
      if (userInput) draftsRef.current.set(conversationId, userInput);
      else draftsRef.current.delete(conversationId);
      newChatWords = draftsRef.current.get(NEW_CHAT_DRAFT_KEY) ?? '';
    }
    draftsRef.current.delete(NEW_CHAT_DRAFT_KEY);
    pendingWatchRef.current += 1;
    restoreRequestIdRef.current += 1;
    restoreAbortRef.current?.abort();
    restoreAbortRef.current = null;
    setRestoringSessionId(undefined);
    setConversationId(undefined);
    setConversationAthleteId(undefined);
    setMessages([welcomeMessage()]);
    setHeavyBagMode(false);
    setUserInput(newChatWords);
    setSessionNotice(undefined);
  }

  // A reopened conversation whose answer is still being written (21G-F1): read
  // the stored messages again, on the live poll's schedule, until the answer is
  // there, and show it as a reopen would. Ends when pendingWatchRef changes.
  async function watchReopenedPendingAnswer(session: OwnedShadowConversation, watchId: number): Promise<void> {
    const placeholderId = `pending-${session.conversationId}`;
    for (const intervalMs of QUEUED_ANSWER_POLL_PHASES.flatMap((phase) => Array<number>(phase.attempts).fill(phase.intervalMs))) {
      await new Promise<void>((resolve) => { window.setTimeout(resolve, intervalMs); });
      if (pendingWatchRef.current !== watchId) return;
      try {
        const stored = await loadOwnedShadowSessionMessages(apiBase(), session.conversationId);
        if (pendingWatchRef.current !== watchId) return;
        if (!isAnswerPending(session.sessionType, stored)) {
          setMessages(mapRestoredMessages(stored, session.sessionType));
          return;
        }
      } catch (error) {
        if (pendingWatchRef.current !== watchId) return;
        if (error instanceof ShadowSessionsRequestError) {
          if (isSessionDeathStatus(error.status)) {
            clearRoleSession();
            router.replace('/login');
            return;
          }
          // The conversation is gone or no longer readable: nothing to wait for.
          if (error.status === 404 || error.status === 403) return;
        }
        // A failed read is not the answer failing: keep watching.
      }
    }
    if (pendingWatchRef.current !== watchId) return;
    setMessages((prev) => prev.map((msg) => (
      msg.id === placeholderId
        ? { ...msg, text: STILL_PROCESSING_TEXT, isAsync: false, state: 'queued' }
        : msg
    )));
  }

  async function handleRestoreSession(session: OwnedShadowConversation): Promise<void> {
    if (isLoading) return;
    pendingWatchRef.current += 1;
    const requestId = restoreRequestIdRef.current + 1;
    restoreRequestIdRef.current = requestId;
    restoreAbortRef.current?.abort();
    const controller = new AbortController();
    restoreAbortRef.current = controller;
    setRestoringSessionId(session.conversationId);
    setSessionNotice(undefined);

    try {
      const storedMessages = await loadOwnedShadowSessionMessages(
        apiBase(),
        session.conversationId,
        controller.signal,
      );
      if (controller.signal.aborted || restoreRequestIdRef.current !== requestId) return;

      const restoredMessages: ShadowMessage[] = mapRestoredMessages(storedMessages, session.sessionType);
      const pending = isAnswerPending(session.sessionType, storedMessages);
      if (pending) {
        restoredMessages.push({
          id: `pending-${session.conversationId}`,
          type: 'shadow',
          text: 'Your Heavy Bag Session is queued.',
          timestamp: formatTimestamp(),
          tier: 'heavy_bag',
          isAsync: true,
          state: 'queued',
          evidenceTier: NO_SERVER_EVIDENCE_TIER,
        });
      }

      // The words in the box belong to the chat they were typed in: put them away under it, and show
      // the chat just opened its own (or an empty box). Reopening the chat already open changes nothing.
      const leaving = openChatRef.current ?? NEW_CHAT_DRAFT_KEY;
      if (leaving !== session.conversationId) {
        if (userInputRef.current) draftsRef.current.set(leaving, userInputRef.current);
        else draftsRef.current.delete(leaving);
        setUserInput(draftsRef.current.get(session.conversationId) ?? '');
        draftsRef.current.delete(session.conversationId);
      }
      setConversationId(session.conversationId);
      setConversationAthleteId(session.athleteId ?? undefined);
      setMessages(restoredMessages.length > 0 ? restoredMessages : [welcomeMessage()]);
      setHeavyBagMode(
        session.sessionType === 'heavy_bag'
        && allowedSessionTypes.includes('heavy_bag'),
      );
      if (pending) void watchReopenedPendingAnswer(session, pendingWatchRef.current);
    } catch (error) {
      if (controller.signal.aborted || restoreRequestIdRef.current !== requestId) return;
      if (error instanceof ShadowSessionsRequestError) {
        if (isSessionDeathStatus(error.status)) {
          clearRoleSession();
          router.replace('/login');
          return;
        }
        if (error.status === 404) {
          setSavedSessions((current) => current.filter(
            (item) => item.conversationId !== session.conversationId,
          ));
          if (conversationId === session.conversationId) {
            setConversationId(undefined);
            setConversationAthleteId(undefined);
            setMessages([welcomeMessage()]);
            setHeavyBagMode(false);
          }
          setSessionNotice('That saved session is no longer available.');
          return;
        }
        if (error.status === 403) {
          setSessionNotice('That session cannot be opened for this account. Your current chat was left unchanged.');
          return;
        }
      }
      setSessionNotice('SHADOW could not restore that session. Your current chat was left unchanged.');
    } finally {
      if (restoreRequestIdRef.current === requestId) {
        setRestoringSessionId(undefined);
        restoreAbortRef.current = null;
      }
    }
  }

  // Shared failure handling for rename and delete. A 404 means the session is
  // already gone server-side, and the honest reaction is the same one the
  // restore path takes: drop it from the list (and detach the live chat if it
  // was the active conversation) rather than leave a card that can only fail.
  function handleSessionActionError(error: unknown, session: OwnedShadowConversation, fallback: string) {
    if (error instanceof ShadowSessionsRequestError) {
      if (isSessionDeathStatus(error.status)) {
        clearRoleSession();
        router.replace('/login');
        return;
      }
      if (error.status === 404) {
        setSavedSessions((current) => current.filter(
          (item) => item.conversationId !== session.conversationId,
        ));
        if (conversationId === session.conversationId) {
          setConversationId(undefined);
          setConversationAthleteId(undefined);
          setMessages([welcomeMessage()]);
          setHeavyBagMode(false);
        }
        setSessionNotice('That saved session is no longer available.');
        return;
      }
      setSessionNotice(error.message);
      return;
    }
    setSessionNotice(fallback);
  }

  function beginRenameSession(session: OwnedShadowConversation) {
    setConfirmDeleteId(undefined);
    setRenamingSessionId(session.conversationId);
    setRenameDraft(session.title);
  }

  async function commitRenameSession(session: OwnedShadowConversation) {
    const normalizedTitle = normalizeShadowSessionTitle(renameDraft);
    if (!normalizedTitle || sessionActionBusyId) return;
    if (normalizedTitle === session.title) {
      setRenamingSessionId(undefined);
      return;
    }
    setSessionActionBusyId(session.conversationId);
    try {
      await renameOwnedShadowSession(apiBase(), session.conversationId, normalizedTitle);
      setSavedSessions((current) => current.map((item) => (
        item.conversationId === session.conversationId
          ? { ...item, title: normalizedTitle, updatedAt: new Date().toISOString() }
          : item
      )));
      setRenamingSessionId(undefined);
      setSessionNotice(undefined);
    } catch (error) {
      handleSessionActionError(error, session, 'SHADOW could not rename that session.');
    } finally {
      setSessionActionBusyId(undefined);
    }
  }

  async function handleDeleteSession(session: OwnedShadowConversation) {
    // First click arms the confirmation; only the second click deletes.
    if (confirmDeleteId !== session.conversationId) {
      setConfirmDeleteId(session.conversationId);
      setRenamingSessionId(undefined);
      return;
    }
    if (sessionActionBusyId) return;
    setSessionActionBusyId(session.conversationId);
    try {
      await deleteOwnedShadowSession(apiBase(), session.conversationId);
      setSavedSessions((current) => current.filter(
        (item) => item.conversationId !== session.conversationId,
      ));
      if (conversationId === session.conversationId) {
        // The active conversation was just deleted; without this, the next
        // send would 404 against the id we deleted ourselves.
        setConversationId(undefined);
        setConversationAthleteId(undefined);
        setMessages([welcomeMessage()]);
        setHeavyBagMode(false);
      }
      // Said the same whether or not the chat was flagged, so a member is
      // never told one was (lane HF7; Jason on Q1, 2026-11-21: "A for both").
      setSessionNotice(`Deleted "${session.title}". Anything the gym must keep for safety is kept for two years.`);
    } catch (error) {
      handleSessionActionError(error, session, 'SHADOW could not delete that session.');
    } finally {
      setConfirmDeleteId(undefined);
      setSessionActionBusyId(undefined);
    }
  }

  /**
   * Hand the person their own SHADOW history as a file.
   *
   * Two things this deliberately does NOT do. It does not call itself "export
   * my data": the server answers exportScope 'conversation_history_only' with
   * completeAccountExport false, and a button promising everything the
   * platform holds would be a bigger claim than the payload. And it does not
   * round the counts away -- an export that left conversations behind says how
   * many, in the notice and in the file, because the person asking for their
   * history is exactly the person with no other way to check.
   */
  async function handleExportOwnData() {
    if (exportBusy) return;
    setExportBusy(true);
    setSessionNotice(undefined);
    try {
      const result = await fetchOwnShadowDataExport(apiBase());
      const blob = new Blob([JSON.stringify(result.payload, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `shadow-history-${result.exportedAt.slice(0, 10)}.json`;
      anchor.click();
      // Revoked immediately: the click has already handed the blob to the
      // browser, and leaving the URL alive keeps the whole conversation
      // history resident in the tab for as long as it stays open.
      URL.revokeObjectURL(url);

      const partial = result.conversationsIncluded < result.conversationsStored;
      setSessionNotice(
        partial
          ? `Downloaded ${result.conversationsIncluded} of your ${result.conversationsStored} conversations `
            + `(one file carries at most ${result.conversationLimit}, and any conversation about an athlete `
            + 'you no longer coach is left out). This is your SHADOW chat history and memory corrections, '
            + 'not everything the gym holds about you.'
          : `Downloaded all ${result.conversationsIncluded} of your conversations. This is your SHADOW chat `
            + 'history and memory corrections, not everything the gym holds about you.',
      );
    } catch (error) {
      if (
        error instanceof ShadowSessionsRequestError
        && isSessionDeathStatus(error.status)
      ) {
        clearRoleSession();
        router.replace('/login');
        return;
      }
      setSessionNotice(
        error instanceof ShadowSessionsRequestError
          ? error.message
          : 'SHADOW could not put your history together. Nothing was downloaded.',
      );
    } finally {
      setExportBusy(false);
    }
  }

  /**
   * File a request to have SHADOW conversation history cleared.
   *
   * This is a REQUEST and the wording never softens that. An organization
   * admin works it from the compliance center; the platform does not delete on
   * this click, and a control that implied otherwise would be the same defect
   * as the dead letter it replaces, wearing a friendlier face.
   *
   * Per-conversation deletion is immediate and sits beside each saved session
   * above -- somebody who wants one chat gone does not need this at all, and
   * the copy says so rather than routing them through a review queue.
   */
  async function handleRequestDeletion() {
    if (deletionBusy) return;
    setDeletionBusy(true);
    setSessionNotice(undefined);
    try {
      await requestOwnShadowDeletion(apiBase());
      const item = await fetchOwnShadowDeletionRequest(apiBase());
      setDeletionRequest(item);
      setDeletionState('loaded');
      setDeletionArmed(false);
      setSessionNotice(
        'Request filed. A gym admin reviews it and clears your SHADOW conversation history -- '
        + 'nothing is deleted yet, and your account, sessions and records are not affected.',
      );
    } catch (error) {
      if (
        error instanceof ShadowSessionsRequestError
        && isSessionDeathStatus(error.status)
      ) {
        clearRoleSession();
        router.replace('/login');
        return;
      }
      setSessionNotice(
        error instanceof ShadowSessionsRequestError
          ? error.message
          : 'SHADOW could not file your request. Nothing was sent.',
      );
    } finally {
      setDeletionBusy(false);
    }
  }

  /* WAITS FOR THE ANSWER (10F-F10). This used to clear the role cache and
     leave for /login in a `finally`, whatever the server said, so a sign-out
     that did not end the session (the HttpOnly cookie still alive) looked
     done, and on a shared tablet /login sent the next person straight back in.
     It now asks the shared sign-out the session bar uses (src/lib/signOut.ts):
     only "done" (OK or 401) clears this page's role cache and leaves, by a full
     document load. Anything else stays, keeps the cache, says why, and Logout
     can be pressed again. */
  async function handleLogout() {
    if (signOutState === 'pending') return;
    setSignOutState('pending');
    const outcome = await endThisSessionWithOutcome();
    if (outcome !== 'done') {
      setSignOutState(outcome);
      return;
    }
    setSignOutState(null);
    clearRoleSession();
    leaveForLogin();
  }

  async function sendFeedback(messageId: string, helpful: boolean, comment?: string) {
    setFeedbackSubmitting((prev) => ({ ...prev, [messageId]: true }));
    setFeedbackErrors((prev) => {
      if (!prev[messageId]) return prev;
      const next = { ...prev };
      delete next[messageId];
      return next;
    });
    try {
      await submitFeedback(messageId, helpful, comment, apiBase());
      setMessages((prev) => prev.map((m) => (
        m.id === messageId ? { ...m, feedbackSent: true } : m
      )));
    } catch (feedbackError) {
      // Only 401 means the session is actually gone. Treating 403 the same way
      // logged a user out mid-conversation over a rating -- any role the chat
      // route admits but the feedback route did not would be ejected to /login
      // by a thumbs-up. A 403 here means "not allowed to rate", not "not
      // signed in", and it should never cost the user their conversation.
      if (feedbackError instanceof ShadowApiError && isSessionDeathStatus(feedbackError.status)) {
        clearRoleSession();
        router.replace('/login');
        return;
      }
      // Everything else was previously swallowed: the thumb stayed unset with
      // no explanation, so the natural response was to click again and spend
      // more of the 30/min feedback budget on a request that could not succeed.
      // The message belongs AT the rating that failed -- it used to go to the
      // session notice above the saved-sessions list, several hundred pixels
      // and one scroll away from the button that had just done nothing.
      setFeedbackErrors((prev) => ({
        ...prev,
        [messageId]: feedbackError instanceof ShadowApiError && feedbackError.status === 429
          ? 'Too much feedback too quickly. Wait a moment and try again.'
          : 'SHADOW could not record that feedback. Your conversation is unaffected.',
      }));
    } finally {
      setFeedbackSubmitting((prev) => ({ ...prev, [messageId]: false }));
    }
  }

  async function callShadowAI(rawQuestion: string): Promise<void> {
    const data = await fetchShadowAI(
      rawQuestion,
      heavyBagMode,
      apiBase(),
      conversationId,
      conversationAthleteId,
      heavyBagMode && backgroundHeavyBag,
      // The same test that shows the Quick / Full buttons below.
      allowedSessionTypes.includes('heavy_bag'),
    );
    if (data.conversationId) {
      setConversationId(data.conversationId);
      const now = new Date().toISOString();
      const persistedSessionType = data.sessionType
        ?? (heavyBagMode ? 'heavy_bag' : 'quick_round');
      setSavedSessions((current) => {
        const existing = current.find((item) => item.conversationId === data.conversationId);
        const session: OwnedShadowConversation = existing
          ? {
              ...existing,
              athleteId: conversationAthleteId ?? existing.athleteId,
              sessionType: persistedSessionType,
              updatedAt: now,
            }
          : {
              conversationId: data.conversationId as string,
              title: rawQuestion.replace(/\s+/g, ' ').trim().slice(0, 80) || 'New conversation',
              athleteId: conversationAthleteId ?? null,
              sessionType: persistedSessionType,
              createdAt: now,
              updatedAt: now,
            };
        return [
          session,
          ...current.filter((item) => item.conversationId !== data.conversationId),
        ];
      });
    }
    const messageId = data.messageId || createMessageId();
    const text = data.state === 'queued' && data.jobId
      ? `Your Heavy Bag Session is queued. Job ID: ${data.jobId}`
      : (data.response || data.error || 'SHADOW encountered an error.');
    addMessage('shadow', text, {
      id: messageId,
      tier: data.state === 'queued' ? 'heavy_bag' : data.tier,
      profileTier: data.profileTier,
      modelUsed: data.modelUsed,
      isAsync: data.state === 'queued',
      jobId: data.jobId,
      state: data.state,
      evidenceTier: data.evidenceTier ?? NO_SERVER_EVIDENCE_TIER,
      evidenceAlsoCites: alsoCitedFrom(data.evidenceAlsoCites),
      // No badge unless the server graded a real answer: not a queued
      // placeholder, not a withheld or degraded reply, and not when the lookup
      // failed (the outage notice below says so on its own).
      evidenceBadge: data.state === 'ok' && data.evidenceTier && data.evidenceNotice !== 'EVIDENCE_RETRIEVAL_UNAVAILABLE'
        ? (data.evidenceSourceGraded === true ? 'source' : 'answer')
        : undefined,
      evidenceNotice: data.evidenceNotice,
      researchFiled: data.researchFiled === true,
      handoff: data.handoff,
      offerPainReport: data.offerPainReport,
      // The server has always computed and returned these; the client dropped
      // them on the floor, so evidence-backed answers showed no receipts.
      citations: data.citations,
      feedbackEligible: (
        data.state === 'ok' || data.state === 'filtered'
      ) && Boolean(data.conversationId) && Boolean(data.messageId),
    });

    if (data.unlockHints?.length) {
      setUnlockHints(data.unlockHints);
    }

    if (data.state === 'queued' && data.jobId) {
      void pollQueuedShadowJob(data.jobId, messageId);
    }
  }

  async function pollQueuedShadowJob(jobId: string, messageId: string): Promise<void> {
    // The old window was 30 x 2s = 60 seconds -- shorter than the operation
    // it bounded: the worker's first claim can take up to its full tick
    // interval (default 30s), and generation itself measures 33-95s. Most
    // real jobs finished AFTER the poll had already told the user "no
    // generated guidance was displayed", which was false. Fast phase for the
    // quick outcomes, then a slow phase that comfortably covers tick + P95
    // generation (~8.5 minutes total).
    const schedule = QUEUED_ANSWER_POLL_PHASES.flatMap((phase) => Array<number>(phase.attempts).fill(phase.intervalMs));

    for (const delayMs of schedule) {
      let status: ShadowJobStatusResult | null;
      try {
        status = await fetchShadowJobStatus(jobId, apiBase());
      } catch (error) {
        if (error instanceof ShadowApiError && isSessionDeathStatus(error.status)) {
          clearRoleSession();
          router.replace('/login');
          return;
        }
        setMessages((prev) => prev.map((msg) => (
          msg.id === messageId
            ? { ...msg, text: 'SHADOW could not verify the queued result. No generated guidance was displayed.', isAsync: false, state: 'degraded', evidenceTier: NO_SERVER_EVIDENCE_TIER, evidenceBadge: undefined }
            : msg
        )));
        return;
      }

      if (!status) {
        break;
      }

      if (status.status === 'completed') {
        const resultStatus = typeof status.output?.resultStatus === 'string'
          ? status.output.resultStatus
          : 'unavailable';
        const safeCompletion = status.safetyStatus === 'passed' && resultStatus === 'ok';
        // A conversation-bound Heavy Bag completion carries the validated
        // answer, its grade, and the citations the server persisted; showing
        // anything else here would diverge from what restore will replay.
        const output = (status.output ?? {}) as Record<string, unknown>;
        const outputResponse = typeof output.response === 'string' && output.response.trim()
          ? output.response
          : null;
        const outputTier = output.evidenceTier;
        const gradedTier = outputTier === 'PROVEN' || outputTier === 'EMERGING'
          || outputTier === 'EXPERIMENTAL' || outputTier === 'RESEARCH_NEEDED'
          ? outputTier
          : NO_SERVER_EVIDENCE_TIER;
        const outputCitations = Array.isArray(output.citations)
          ? (output.citations as Array<Record<string, unknown>>)
              .filter((entry) => typeof entry.evidenceId === 'string'
                && typeof entry.token === 'string'
                && typeof entry.sourceTitle === 'string'
                && typeof entry.documentName === 'string')
              .map((entry) => ({
                evidenceId: entry.evidenceId as string,
                token: entry.token as string,
                sourceTitle: entry.sourceTitle as string,
                documentName: entry.documentName as string,
                ...(typeof entry.studyPopulation === 'string' ? { studyPopulation: entry.studyPopulation } : {}),
                ...(typeof entry.populationApplicability === 'string' ? { populationApplicability: entry.populationApplicability } : {}),
              }))
          : [];
        // The completion carries the persisted assistant message's server id.
        // Adopting it makes this bubble identical to a restored message --
        // including feedback eligibility, which keys on the server id.
        const serverMessageId = typeof output.assistantMessageId === 'string' && output.assistantMessageId
          ? output.assistantMessageId
          : null;
        setMessages((prev) => prev.map((msg) => (
          msg.id === messageId
            ? {
                ...msg,
                id: safeCompletion && serverMessageId ? serverMessageId : msg.id,
                text: safeCompletion
                  ? (outputResponse
                    ?? 'Heavy Bag Session completed. Open Scout Reports to review the server-validated result.')
                  : 'SHADOW withheld or could not produce this queued result. No generated guidance was displayed.',
                isAsync: false,
                state: safeCompletion ? 'ok' : 'degraded',
                evidenceTier: safeCompletion && outputResponse ? gradedTier : NO_SERVER_EVIDENCE_TIER,
                evidenceAlsoCites: safeCompletion && outputResponse ? alsoCitedFrom(output.evidenceAlsoCites) : undefined,
                evidenceBadge: safeCompletion && outputResponse && gradedTier === outputTier
                  ? (output.evidenceSourceGraded === true ? 'source' : 'answer')
                  : undefined,
                citations: safeCompletion && outputCitations.length > 0 ? outputCitations : undefined,
                feedbackEligible: Boolean(safeCompletion && serverMessageId && outputResponse),
              }
            : msg
        )));
        return;
      }

      if (status.status === 'failed' || status.status === 'cancelled') {
        setMessages((prev) => prev.map((msg) => (
          msg.id === messageId
            ? { ...msg, text: 'Heavy Bag Session failed. No generated guidance was displayed.', isAsync: false, state: 'degraded', evidenceTier: NO_SERVER_EVIDENCE_TIER, evidenceBadge: undefined }
            : msg
        )));
        return;
      }

      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, delayMs);
      });
    }

    setMessages((prev) => prev.map((msg) => (
      msg.id === messageId
        ? {
            ...msg,
            // Truthful timeout: the JOB is not known to have failed -- this
            // page just stopped watching. For Heavy Bag the completed answer
            // is appended to this conversation server-side regardless, so
            // the message says where it will appear instead of implying the
            // work was lost.
            text: STILL_PROCESSING_TEXT,
            isAsync: false,
            state: 'queued',
            evidenceTier: NO_SERVER_EVIDENCE_TIER,
            evidenceBadge: undefined,
          }
        : msg
    )));
  }

  function handleAIFallback(error: unknown) {
    if (error instanceof ShadowApiError) {
      // Only a missing session ends the chat. A 403 (role/scope denial) must
      // stay in-conversation -- same policy as sendFeedback after the
      // platform_owner thumbs-up fix.
      if (isSessionDeathStatus(error.status)) {
        clearRoleSession();
        router.replace('/login');
        return;
      }
      if (error.status === 404 && conversationId) {
        // The server no longer has this conversation, so the id is dead --
        // kept, it re-404s every later send and the chat is wedged for good.
        // The restore path already recovers from exactly this state; this is
        // the same recovery on the send path. The transcript stays: what is
        // on screen really was said, only the server-side continuation is
        // gone, and the next message starts a fresh conversation.
        const deadConversationId = conversationId;
        setSavedSessions((current) => current.filter(
          (item) => item.conversationId !== deadConversationId,
        ));
        setConversationId(undefined);
        setConversationAthleteId(undefined);
        addMessage(
          'shadow',
          'This chat no longer exists, so it cannot be continued. Your next message starts a new chat.',
          { state: 'filtered', evidenceTier: NO_SERVER_EVIDENCE_TIER },
        );
        return;
      }
      addMessage(
        'shadow',
        error.safeMessage,
        { state: error.status >= 500 ? 'degraded' : 'filtered', evidenceTier: NO_SERVER_EVIDENCE_TIER, handoff: error.handoff, offerPainReport: error.offerPainReport },
      );
      return;
    }

    addMessage(
      'shadow',
      'SHADOW could not be reached. No answer was shown.',
      { state: 'degraded', evidenceTier: NO_SERVER_EVIDENCE_TIER },
    );
  }

  async function handleSendMessage(e: SyntheticEvent) {
    e.preventDefault();
    if (!userInput.trim() || isLoading || restoringSessionId) return;
    pendingWatchRef.current += 1;
    // A watch that just ended must not leave its waiting line standing as if
    // it were still being watched.
    setMessages((prev) => prev.map((msg) => (
      msg.id.startsWith('pending-') && msg.isAsync
        ? { ...msg, text: STILL_PROCESSING_TEXT, isAsync: false }
        : msg
    )));

    const rawQuestion = userInput.trim();
    // Refused here, before the box is cleared, so the question is still there
    // to shorten. The route applies the same limit from the same module.
    if (isShadowMessageTooLong(rawQuestion)) {
      addMessage('shadow', SHADOW_MESSAGE_TOO_LONG_RESPONSE, {
        state: 'filtered',
        evidenceTier: NO_SERVER_EVIDENCE_TIER,
      });
      return;
    }
    addMessage('user', rawQuestion);
    setUserInput('');
    setIsLoading(true);

    try {
      await callShadowAI(rawQuestion);
    } catch (error) {
      handleAIFallback(error);
    } finally {
      setIsLoading(false);
    }
  }

  // Once in each card: above the words where no answer was given, under a real answer otherwise.
  const talkToSomeone = (msg: ShadowMessage) => {
    if (msg.type !== 'shadow' || !msg.handoff) return null;
    const apart = personComesFirst(msg) ? 'mb-[var(--s4)]' : 'mt-[var(--s3)]';
    return (
      <div {...hang(apart, `${apart} ${s.turned}`)}>
        <span className="badge badge--restricted">
          <i aria-hidden="true">▲</i>
          Talk to someone about this
        </span>
        <p className={`mt-[var(--s2)] max-w-[66ch] text-[16px] leading-[1.6] text-[color:var(--bone-300)]${words}`}>
          {msg.handoff}
        </p>
        {msg.offerPainReport ? (
          <div className="mt-[var(--s3)]">
            <Link href={PAIN_REPORT_HREF} className="btn min-h-[var(--tap)]" aria-describedby={`pain-report-${msg.id}`}>
              Tell my coach
            </Link>
            <p id={`pain-report-${msg.id}`} className={`mt-[var(--s2)] max-w-[66ch] text-[16px] leading-[1.6] text-[color:var(--bone-300)]${words}`}>
              Opens the pain report. Nothing is sent until you save it.
            </p>
          </div>
        ) : null}
      </div>
    );
  };

  // New look: the box to write in and its button stand on the corner's stool, one piece that stays in reach.
  const onTheStool = (writing: ReactNode) => (newLook ? <div ref={stoolRef} className={turnedAway ? `${s.stool} ${s.letGo}` : s.stool}>{writing}</div> : writing);

  // Role denial does not need capabilities; show it as soon as auth is known.
  if (authChecked && !chatRoleAllowed) {
    return (
      <main className="room room--night min-h-screen bg-[var(--hide-950)] text-[color:var(--bone-300)]">
        <div className="mx-auto flex min-h-screen max-w-5xl flex-col items-center justify-center gap-6 border border-[color:var(--brass-900)] px-6">
          <div className="text-center">
            <p className="t-eyebrow">SHADOW</p>
            <RefusalStamp
              kind="wrong_door"
              detail="this account cannot use SHADOW chat"
              className="mt-[var(--s3)]"
            />
            <p className="t-muted mt-[var(--s4)] max-w-md">
              You are still signed in — return to your dashboard or sign out.
            </p>
          </div>
          {/* The two ways out of a denial, on the design system's own control
              rather than a hand-rolled one. The pair used to carry identical
              one-off classes with no height on either, and the two did NOT come
              out the same size: globals.css floors `button` at 44px in @layer
              base and deliberately exempts `a`, so Logout landed at 44px and
              Dashboard at roughly 30 -- two controls that read as a pair,
              built as a pair, rendering as a mismatched pair, on a screen whose
              entire content is a refusal and these two links. .btn--ghost is
              the quiet variant this ground already uses everywhere else, and
              .btn carries the 44px and the stencil voice for both. */}
          <div className="flex flex-wrap items-center justify-center gap-3">
            <Link href="/dashboard" className="btn btn--ghost">
              Dashboard
            </Link>
            <button type="button" onClick={handleLogout} disabled={signOutState === 'pending'} className="btn btn--ghost">
              Logout
            </button>
          </div>
          {signOutState === 'refused' || signOutState === 'unanswered' ? (
            <p role="alert" className="t-muted max-w-md text-center">
              <span aria-hidden="true">▲ </span>
              <span>{SIGN_OUT_WORDS[signOutState]}</span>
            </p>
          ) : null}
        </div>
      </main>
    );
  }

  if (!authChecked || !capabilitiesLoaded) {
    return (
      <main className="room room--night min-h-screen bg-[var(--hide-950)] text-[color:var(--bone-300)]">
        <div className="mx-auto flex min-h-screen max-w-5xl items-center justify-center border border-[color:var(--brass-900)] rounded-none px-6">
          <div className="text-center">
            <h1 className="t-command" style={{ fontSize: 'var(--t-lg)' }}>Opening SHADOW</h1>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="room room--night min-h-screen bg-[var(--hide-950)] text-[color:var(--bone-300)]">
      <header {...hang('border-b border-[color:var(--brass-900)]', s.ropes)}>
        <div {...hang('mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-4 px-6 py-5', s.rail)}>
          <div {...(newLook ? { className: s.towel, 'data-paper': true } : {})}>
            {/* A family member sees no mode name, role code or LIVE marker:
                none of them is something an athlete or parent acts on (UXB-21). */}
            {familyFacing ? null : <p className="t-eyebrow">{getModeHeadingLabel(mode)}</p>}
            <h1 className="t-command mt-[var(--s2)]" style={{ fontSize: 'var(--t-xl)' }}>{heading}</h1>
            <p className="t-muted mt-[var(--s2)]">{intro}</p>
          </div>
          {/* No local Logout. The signed-in chrome already carries one, and
              the refusal screen's Logout uses the same shared sign-out
              (src/lib/signOut.ts) the global control does -- so this button was a second door to the
              same room, two tab stops apart, on the surface where a mis-click
              costs an in-progress conversation. The refusal screen below keeps
              its own Logout: the global bar suppresses itself there, so that
              one is the only way out. */}
          {familyFacing ? null : (
            <div {...hang('flex flex-wrap items-center gap-[var(--s4)] text-right', s.tagged)}>
              <div {...(newLook ? { className: s.tag, 'data-paper': true } : {})}>
                <p className="t-label">Role: {roleLabel}</p>
                {context ? <p className="t-label mt-[var(--s1)]">Context: {context}</p> : null}
                <p className="t-data mt-[var(--s2)] uppercase tracking-[0.12em] text-[color:var(--bone-300)]">LIVE</p>
              </div>
            </div>
          )}
        </div>
      </header>

      <div ref={setCorner} {...hang('mx-auto w-full max-w-5xl px-6 py-6', s.room)}>
        {familyFacing ? null : (
        <section {...hang('mat-leather mb-[var(--s4)] grid gap-[var(--s4)] rounded-[var(--r-lg)] p-[var(--s5)] md:grid-cols-3', `mat-leather ${s.scope}`)}>
          <div>
            <p className="t-eyebrow">Scope</p>
            <p className="t-body mt-[var(--s2)]">{scopeSummary}</p>
          </div>
          <div>
            <p className="t-eyebrow">Authority Boundary</p>
            <p className="t-body mt-[var(--s2)]">SHADOW can improve learning and generate research. SHADOW cannot clear, diagnose, prescribe, or override human authority.</p>
          </div>
          <div>
            <p className="t-eyebrow">When Evidence Is Weak</p>
            <p className="t-body mt-[var(--s2)]">Use The Library and Research Inbox. Unknowns should become research requirements, not fake certainty.</p>
          </div>
        </section>
        )}

        {unlockHints.some((hint) => hint.closeToUnlocking) ? (
          <section
            aria-label="SHADOW features close to unlocking"
            {...hang('mat-leather mb-[var(--s4)] rounded-[var(--r-lg)] p-[var(--s5)]', `mat-leather ${s.sheet}`)}
          >
            <p className="t-eyebrow">
              {unlockHints.filter((hint) => hint.closeToUnlocking).length} feature
              {unlockHints.filter((hint) => hint.closeToUnlocking).length === 1 ? '' : 's'} close to unlocking
            </p>
          </section>
        ) : null}

        <section data-kept=""
          aria-label="Saved SHADOW sessions"
          {...hang('mat-leather mb-[var(--s4)] rounded-[var(--r-lg)] p-[var(--s5)]', `mat-leather ${s.sheet}`)}
        >
          <div className="flex flex-wrap items-center justify-between gap-[var(--s3)]">
            <div>
              <p className="t-eyebrow">Saved sessions</p>
              <p className="t-muted mt-[var(--s2)]">
                {familyFacing
                  ? 'Your past chats.'
                  : 'Your server-stored conversation history. Chat content is not stored in this browser.'}
              </p>
            </div>
            <div className="flex flex-wrap gap-[var(--s2)]">
              {/* "Download my history", not "Export my data". The payload is
                  SHADOW conversations and memory corrections, and the server
                  says so itself (completeAccountExport: false). A door labelled
                  with the bigger claim would be the more useful-sounding one
                  and the false one. */}
              <button
                type="button"
                onClick={() => void handleExportOwnData()}
                disabled={exportBusy || isLoading}
                className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
              >
                {exportBusy ? 'Preparing…' : 'Download my history'}
              </button>
              <button
                type="button"
                onClick={handleNewChat}
                disabled={isLoading}
                className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
              >
                New chat
              </button>
            </div>
          </div>

          {sessionNotice ? (
            <p role="status" className="t-body mt-[var(--s3)]">{sessionNotice}</p>
          ) : null}

          {/* THE DELETION REQUEST.
              Below the download and below the notice, because it is the
              heavier of the two and should not be the first control a hand
              lands on.

              It renders NOTHING while the check is loading or unavailable. A
              control that appeared before the platform knew whether a request
              was already pending would invite a second one, and "you have not
              asked" is not a claim this screen may make on a failed read. */}
          {deletionState === 'loaded' && (
            <div className="mt-[var(--s3)] rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.18)] p-[var(--s3)]">
              {deletionRequest && (deletionRequest.status === 'pending' || deletionRequest.status === 'approved') ? (
                <p className="t-muted">
                  You have asked for your SHADOW conversation history to be cleared. A gym admin
                  reviews it. Nothing has been deleted yet, and asking again would not make it
                  sooner.
                </p>
              ) : deletionRequest?.status === 'completed' ? (
                <p className="t-muted">
                  Your SHADOW conversation history was cleared, except anything the gym must keep
                  for safety, which is kept for two years. Anything you have said since is still
                  here, and you can ask again.
                </p>
              ) : (
                <>
                  {deletionRequest?.status === 'denied' && (
                    /* Said plainly rather than hidden. A person whose request
                       was refused is entitled to know it was refused, not to
                       find a fresh button and wonder whether the last one
                       worked. */
                    <p className="t-muted mb-[var(--s2)]">
                      Your last request was reviewed and declined. Ask your coach or a gym admin
                      why before asking again.
                    </p>
                  )}
                  {deletionArmed ? (
                    <>
                      <p className="t-body">
                        This asks a gym admin to clear every SHADOW conversation on this account.
                        It is a request, not a deletion — nothing goes until an admin works it.
                        Your account, your sessions and your training records are not affected. To
                        remove one chat now, use Delete beside it in the list below.
                      </p>
                      <div className="mt-[var(--s2)] flex flex-wrap gap-[var(--s2)]">
                        <button
                          type="button"
                          disabled={deletionBusy}
                          onClick={() => void handleRequestDeletion()}
                          className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {deletionBusy ? 'Sending…' : 'Send the request'}
                        </button>
                        <button
                          type="button"
                          disabled={deletionBusy}
                          onClick={() => setDeletionArmed(false)}
                          className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          Cancel
                        </button>
                      </div>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setDeletionArmed(true)}
                      className="btn btn--ghost"
                    >
                      Ask for my history to be cleared
                    </button>
                  )}
                </>
              )}
            </div>
          )}

          {!sessionsLoading && sessionsListUnavailable && savedSessions.length > 0 ? (
            <p className="t-muted mt-[var(--s3)]">Older saved sessions could not be loaded.</p>
          ) : null}
          {sessionsLoading ? (
            <p className="t-muted mt-[var(--s3)]">Loading saved sessions...</p>
          ) : savedSessions.length === 0 ? (
            <p className="t-muted mt-[var(--s3)]">
              {sessionsListUnavailable ? 'Saved sessions could not be loaded.' : 'No saved sessions yet.'}
            </p>
          ) : (
            <div {...hang('mt-[var(--s3)] grid max-h-[233px] gap-[var(--s3)] overflow-y-auto md:grid-cols-2', s.chats)}>
              {savedSessions.map((session) => {
                const selected = conversationId === session.conversationId;
                const restoring = restoringSessionId === session.conversationId;
                const renaming = renamingSessionId === session.conversationId;
                const armedDelete = confirmDeleteId === session.conversationId;
                const busy = sessionActionBusyId === session.conversationId;
                return (
                  <div
                    key={session.conversationId}
                    className={`mat-leather--raised rounded-[var(--r-md)] border transition ${
                      selected
                        ? 'border-[color:var(--brass-700)]'
                        : 'border-[color:var(--brass-900)] hover:border-[color:var(--brass-800)]'
                    }`}
                  >
                    {renaming ? (
                      <form
                        className="p-[var(--s3)]"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void commitRenameSession(session);
                        }}
                      >
                        <label className="sr-only" htmlFor={`rename-${session.conversationId}`}>
                          New name for {session.title}
                        </label>
                        <input
                          id={`rename-${session.conversationId}`}
                          value={renameDraft}
                          onChange={(event) => setRenameDraft(event.target.value)}
                          maxLength={120}
                          autoFocus
                          disabled={busy}
                          className="input"
                        />
                        <div className="mt-[var(--s3)] flex flex-wrap gap-[var(--s3)]">
                          <button
                            type="submit"
                            disabled={busy || !renameDraft.trim()}
                            className="btn disabled:opacity-50"
                          >
                            {busy ? 'Saving…' : 'Save'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setRenamingSessionId(undefined)}
                            disabled={busy}
                            className="btn btn--ghost disabled:opacity-50"
                          >
                            Cancel
                          </button>
                        </div>
                      </form>
                    ) : (
                      <>
                        <button
                          type="button"
                          aria-pressed={selected}
                          onClick={() => void handleRestoreSession(session)}
                          disabled={isLoading || busy}
                          className="w-full p-[var(--s3)] text-left disabled:opacity-50"
                        >
                          {/* Not .t-command: a session title is the user's own
                              sentence, and the stencil voice uppercases it. */}
                          <span {...hang('t-body block truncate font-semibold text-[color:var(--bone-100)]', 't-body block font-semibold')}>
                            {restoring ? 'Restoring…' : session.title}
                          </span>
                          <span className="t-label mt-[var(--s1)] block">
                            {sessionTypeWords(session.sessionType)} · {formatGymDateShort(session.updatedAt)}
                          </span>
                        </button>
                        <div className="flex flex-wrap items-center gap-[var(--s3)] border-t border-[color:var(--brass-900)] p-[var(--s3)]">
                          <button
                            type="button"
                            onClick={() => beginRenameSession(session)}
                            disabled={busy || isLoading}
                            className="btn btn--ghost disabled:opacity-50"
                          >
                            Rename
                          </button>
                          {/* Armed delete keeps --restricted, not --locked or
                              .btn--danger: losing your own saved chat is not a
                              child in danger. Same amber the rest of this room
                              uses for "weigh this", on the system's control. */}
                          <button
                            type="button"
                            onClick={() => void handleDeleteSession(session)}
                            disabled={busy || isLoading}
                            className={`btn btn--ghost disabled:opacity-50 ${
                              armedDelete
                                ? 'border-[color:var(--restricted)] text-[color:var(--restricted-ink)]'
                                : ''
                            }`}
                          >
                            {busy && armedDelete ? 'Deleting…' : armedDelete ? 'Confirm delete' : 'Delete'}
                          </button>
                          {armedDelete && !busy ? (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(undefined)}
                              className="btn btn--ghost"
                            >
                              Keep
                            </button>
                          ) : null}
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section {...hang('mat-leather rounded-[var(--r-lg)] p-[var(--s5)]', s.canvas, true)}>
          <ShadowDisclosure
            label="What the evidence labels mean"
            className={newLook ? s.key : 'mat-leather--raised mb-[var(--s3)] rounded-[var(--r-md)] px-[var(--s3)]'}
          >
            <ul className="mt-[var(--s2)] space-y-[var(--s1)]">
              {EVIDENCE_TIER_ORDER.map((tier) => (
                <li key={tier} {...hang('t-muted', `t-muted ${s.sample} ${EVIDENCE_TIER_SHADOWS[tier]}`)}>
                  <span className="t-label">{getEvidenceTierLabel(tier)}:</span>{' '}
                  {EVIDENCE_TIER_MEANINGS[tier]}
                </li>
              ))}
            </ul>
          </ShadowDisclosure>
          {/* The transcript is a log, and it was a bare scrolling <div>: a
              screen reader was told nothing when an answer arrived, and a
              keyboard user could not scroll it at all because nothing in it
              could hold focus. role="log" with additions-only politeness is
              the pattern research/chat already uses. */}
          <div
            ref={logRef}
            role="log"
            aria-live="polite"
            aria-relevant="additions"
            aria-label="SHADOW conversation"
            tabIndex={0}
            {...hang('mb-[var(--s5)] max-h-[550px] space-y-[var(--s4)] overflow-y-auto pr-[var(--s2)]', s.talk)}
          >
            {messages.map((msg, messageIndex) => (
              <div
                key={msg.id}
                {...hang(`flex gap-3 ${msg.type === 'user' ? 'justify-end' : 'justify-start'}`, `${s.said} ${msg.type === 'user' ? s.byYou : s.byShadow}`)}
              >
                <div
                  {...hang(`max-w-[80%] border px-4 py-3 transition-colors ${
                    msg.type === 'user'
                      ? 'border-[color:var(--brass-700)] bg-[var(--hide-700)] text-[color:var(--bone-100)]'
                      : `border-[color:var(--brass-900)] bg-[var(--hide-900)] text-[color:var(--bone-300)] ${EVIDENCE_TIER_STYLES[msg.evidenceTier ?? NO_SERVER_EVIDENCE_TIER]}`
                  }`, msg.type === 'user'
                    ? s.tape
                    : `${s.card} ${msg.evidenceTier && msg.evidenceBadge ? EVIDENCE_TIER_SHADOWS[msg.evidenceTier] : s.flat}`, true)}
                >
                  {personComesFirst(msg) ? talkToSomeone(msg) : null}
                  {/* THE ANSWER FIRST, AND AT A SIZE MEANT FOR READING.
                      `.t-body` is 14px: right for a caption in a table, wrong
                      for four paragraphs of coaching guidance read on a phone
                      in a gym. 16px/1.6 capped near 66 characters is the
                      running-text setting, and the answer is rendered as real
                      paragraphs and lists rather than one wall of text --
                      through React text nodes only, never HTML, so nothing a
                      model emits can become markup. */}
                  {msg.type === 'shadow' ? (
                    <ShadowStructuredProse
                      text={msg.text}
                      className={`max-w-[66ch] space-y-[var(--s3)] text-[16px] leading-[1.6]${words}`}
                    />
                  ) : (
                    <p className={`max-w-[66ch] text-[16px] leading-[1.6]${words}`}>{msg.text}</p>
                  )}
                  {/* "Strongest source" names a source, so it appears only when
                      a cited source graded the answer; a graded answer with no
                      cited source reads "Evidence"; an answer the server never
                      graded has no badge (Overwatch 2026-10-18, under Jason's
                      "Strongest + also-cites" ruling on audit item 11). */}
                  {msg.type === 'shadow' && msg.evidenceTier && msg.evidenceBadge ? (
                    <p
                      className="t-label mt-[var(--s3)]"
                      title={EVIDENCE_TIER_MEANINGS[msg.evidenceTier]}
                    >
                      {msg.evidenceBadge === 'source' ? 'Strongest source' : 'Evidence'}: {getEvidenceTierLabel(msg.evidenceTier)}
                    </p>
                  ) : null}
                  {/* The answer's other sources, when they grade differently
                      (Jason, audit item 11 "A: Strongest + also-cites"). */}
                  {msg.type === 'shadow' && msg.evidenceTier && msg.evidenceBadge === 'source' && msg.evidenceAlsoCites?.length ? (
                    <p className="t-label mt-[var(--s1)]">
                      Also cites: {msg.evidenceAlsoCites.map(getEvidenceTierLabel).join(', ')}
                    </p>
                  ) : null}
                  {msg.type === 'shadow' && msg.evidenceNotice === 'EVIDENCE_RETRIEVAL_UNAVAILABLE' ? (
                    <p className="t-label mt-[var(--s1)]">
                      Evidence lookup temporarily unavailable -- graded without it.
                    </p>
                  ) : null}
                  {/* Said in a sentence, not left to the tier badge. "Research
                      Needed" describes the evidence; it does not tell a coach
                      that what they just read is unsourced and should not be
                      acted on alone. Amber rather than the tier's red, because
                      this is an answer to weigh, not a refusal. */}
                  {/* Set at reading size, not caption size. This sentence and
                      the handoff below it were the two smallest things in the
                      bubble at 12.5px, under an answer at 16 -- the shape that
                      reads as fine print, which is exactly what a limitation
                      must not read as. */}
                  {msg.type === 'shadow' && msg.evidenceNotice === 'NO_VERIFIED_EVIDENCE' ? (
                    <p className={`mt-[var(--s2)] max-w-[66ch] text-[16px] leading-[1.6] text-[color:var(--restricted)]${words}`}>
                      No verified Library evidence matched this question. Treat the answer above as
                      unsourced -- confirm it with a coach before acting on it.
                    </p>
                  ) : null}
                  {/* PROPOSED copy. The server files the question before it answers
                      (F-054), and says so only when the row exists. Staff see the
                      stored status below instead. */}
                  {msg.type === 'shadow' && msg.evidenceNotice === 'NO_VERIFIED_EVIDENCE' && !mayFileResearch && msg.researchFiled ? (
                    <p className="t-body mt-[var(--s2)]" data-testid="research-passed">Passed to the gym administrator.</p>
                  ) : null}
                  {msg.type === 'shadow' && msg.evidenceNotice === 'NO_VERIFIED_EVIDENCE' && mayFileResearch
                    ? (() => {
                        const question = questionBefore(messageIndex);
                        const key = researchKeyForQuestion(question, conversationAthleteId);
                        if (!key || researchFilingsRead === 'idle') return null;
                        const filed = researchFilings[key];
                        const error = researchFilingError[key];
                        return (
                          <div className="mt-[var(--s2)] flex flex-wrap items-center gap-[var(--s2)]" data-testid="research-filing">
                            {filed ? (
                              <p className="t-body" key="filed">
                                {filed.status ? `Filed as research: ${filed.status}.` : 'Filed as research.'}{' '}
                                <Link href="/research" className="t-label">Open research</Link>
                              </p>
                            ) : (
                              <>
                                <p className="t-body" key={researchFilingsRead}>
                                  {researchFilingsRead === 'failed'
                                    ? 'Could not check whether this was filed as research.'
                                    : 'Not filed as research yet.'}
                                </p>
                                <button
                                  type="button"
                                  className="btn btn--ghost"
                                  disabled={researchFilingBusy === key}
                                  aria-label={`File as research: ${question.trim().slice(0, 120)}`}
                                  onClick={() => void fileAsResearch(question)}
                                >
                                  File as research
                                </button>
                              </>
                            )}
                            {error ? <p className="t-body text-[color:var(--restricted)]">{error}</p> : null}
                          </div>
                        );
                      })()
                    : null}
                  {/* Law 2/3: a response state is a queue outcome, so it rides
                      the badge ladder -- glyph plus uppercase word, never a
                      one-off chip. Withheld and degraded are --restricted, not
                      --locked: neither is a medical or safeguarding refusal.
                      A queued answer is not an outcome yet, so it wears the
                      administrative rung. */}
                  {msg.type === 'shadow' && msg.state && msg.state !== 'ok' ? (
                    <p {...hang('mt-[var(--s3)]', msg.state === 'queued' ? 'mt-[var(--s3)]' : `mt-[var(--s3)] ${s.turned}`)}>
                      <span className={`badge ${msg.state === 'queued' ? 'badge--filed' : 'badge--restricted'}`}>
                        <i aria-hidden="true">{msg.state === 'queued' ? '◌' : '▲'}</i>
                        {responseStateWords(msg.state)}
                      </span>
                    </p>
                  ) : null}
                  {personComesFirst(msg) ? null : talkToSomeone(msg)}
                  {/* THE RATING, ON ANSWERS THAT CAN ACTUALLY CARRY ONE.
                      This block used to render under every SHADOW bubble
                      including the welcome, where the only thing it could do
                      was sit there disabled with a required-reason textarea
                      three rows tall -- a form asking for a paragraph before
                      it would accept the word "yes". The endpoint never
                      wanted that paragraph. ShadowFeedback renders nothing
                      unless the message is a durable server answer, asks one
                      question, and only asks for a reason when the answer is
                      that it did not help. */}
                  {msg.type === 'shadow' ? (
                    <ShadowFeedback
                      messageId={msg.id}
                      eligible={Boolean(msg.feedbackEligible)}
                      sent={Boolean(msg.feedbackSent)}
                      submitting={Boolean(feedbackSubmitting[msg.id])}
                      error={feedbackErrors[msg.id]}
                      onSubmit={(helpful, comment) => void sendFeedback(msg.id, helpful, comment)}
                    />
                  ) : null}
                  {/* THE MACHINERY, COLLAPSED. Which tier answered, which model
                      ran, and when are diagnostics: they told an athlete
                      nothing about whether to trust the answer, and they sat
                      between the answer and the controls at full contrast.
                      Behind one disclosure, in the order someone debugging
                      would want them. */}
                  {/* Staff only: the model and tier are for whoever debugs an
                      answer, not for an athlete or parent (UXB-21). */}
                  {msg.type === 'shadow' && !familyFacing && (msg.tier || msg.modelUsed) ? (
                    <ShadowDisclosure label="Details" className="mt-[var(--s3)] border-t border-[color:var(--brass-900)]">
                      <ul className="space-y-[var(--s1)]">
                        {msg.tier ? (
                          <li className="t-data text-[color:var(--bone-400)]">
                            {msg.tier === 'heavy_bag' ? 'Heavy Bag' : 'Quick Round'}
                            {getProfileTierLabel(msg.profileTier)}
                            {msg.isAsync ? ' · Processing...' : ''}
                          </li>
                        ) : null}
                        {msg.modelUsed ? (
                          <li className="t-data text-[color:var(--bone-400)]">Model: {msg.modelUsed}</li>
                        ) : null}
                        <li className="t-data text-[color:var(--bone-400)]">Answered {msg.timestamp}</li>
                      </ul>
                    </ShadowDisclosure>
                  ) : null}
                  {/* The receipts. Kept out of the always-visible band because
                      the grade above already states how well evidenced the
                      answer is; this is for the reader who wants to go and
                      read the source. */}
                  {msg.type === 'shadow' && msg.citations?.length ? (
                    <ShadowDisclosure
                      label={`Sources (${msg.citations.length})`}
                      className="border-t border-[color:var(--brass-900)]"
                    >
                      <ul className="space-y-[var(--s1)]">
                        {msg.citations.map((citation) => (
                          <li key={citation.evidenceId} className="t-data text-[color:var(--bone-400)]">
                            [{citation.token}] {citation.sourceTitle} — {citation.documentName}
                            {/* Who the evidence is about and whether a reviewer confirmed it fits
                                our athletes (D24): a label, never a limit. */}
                            {citationPopulationLines(citation).map((line) => (
                              <span key={line} className="block">{line}</span>
                            ))}
                            {/* The passage itself, sent only within the rights
                                rule (A-Q11); a licensed or unknown source stays
                                a title. */}
                            {citation.excerpt ? (
                              <blockquote className="t-body mt-[var(--s1)] border-l-2 border-[color:var(--brass-900)] pl-[var(--s3)] text-[color:var(--bone-300)]">
                                {citation.excerpt}
                              </blockquote>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    </ShadowDisclosure>
                  ) : null}
                  {/* A bubble with nothing to collapse -- your own question,
                      the opening line, a network error -- keeps its clock
                      where it always was. A disclosure holding one timestamp
                      would be furniture. */}
                  {msg.type === 'user' || !(msg.tier || msg.modelUsed) ? (
                    <p {...hang('t-data mt-[var(--s2)] text-[color:var(--bone-400)]', `t-data mt-[var(--s2)] ${s.hour}`)}>{msg.timestamp}</p>
                  ) : null}
                </div>
              </div>
            ))}
            {isLoading ? (
              <div {...hang('flex justify-start', `${s.said} ${s.byShadow}`)}>
                <div {...hang('mat-leather--raised rounded-[var(--r-md)] px-[var(--s4)] py-[var(--s3)]', `${s.card} ${s.flat}`, true)}>
                  {/* Announced, not just drawn. Inside a polite log a screen
                      reader may or may not read an inserted node; role="status"
                      says this one is a state change worth hearing. */}
                  <p role="status" className="t-label">
                    Working on your {heavyBagMode ? 'deep' : 'quick'} answer…
                  </p>
                </div>
              </div>
            ) : null}
            <div ref={messagesEndRef} />
          </div>

          {allowedSessionTypes.includes('heavy_bag') && Object.keys(modelStatus).length > 0 ? (
            <div {...hang('mb-[var(--s3)] flex flex-wrap gap-[var(--s3)]', s.lights)}>
              {/* Deliberately NOT the badge ladder: a model's deployment state
                  is not a safety or queue rung, and badge--cleared means
                  CLEARED. Telemetry voice on a brass chip instead. */}
              {Object.values(modelStatus).map((model) => (
                <span
                  key={model.displayName}
                  {...hang(`t-data rounded-[var(--r-md)] border px-[var(--s3)] py-[var(--s1)] uppercase ${model.available ? 'border-[color:var(--brass-700)] text-[color:var(--bone-300)]' : 'border-[color:var(--brass-800)] text-[color:var(--bone-400)]'}`, `t-data px-[var(--s3)] py-[var(--s1)] uppercase ${s.lamp}`)}
                  title={`${model.tier} tier -- ${model.available ? 'live' : 'not deployed yet'}`}
                >
                  {model.available ? '● ' : '○ '}{model.displayName}
                </span>
              ))}
            </div>
          ) : null}

          <form onSubmit={handleSendMessage} {...hang('flex flex-col gap-[var(--s3)]', s.form)}>
            {allowedSessionTypes.includes('heavy_bag') ? (
              <fieldset {...hang('flex flex-wrap items-center gap-[var(--s3)]', s.depth)}>
                {/* "Quick" / "Heavy Bag" was the room's own vocabulary printed
                    on a toggle that showed its STATE -- so the button read
                    "Quick" while you were in quick mode and pressing it did
                    the opposite of what it said. Same two modes, same request
                    field, named by what you get. */}
                <legend className="t-label mb-[var(--s2)]">How deep should the answer go?</legend>
                <button
                  type="button"
                  onClick={() => setHeavyBagMode(false)}
                  disabled={Boolean(restoringSessionId)}
                  aria-pressed={!heavyBagMode}
                  className={`btn disabled:cursor-not-allowed disabled:opacity-60 ${heavyBagMode ? 'btn--ghost' : ''}`}
                >
                  Quick answer
                </button>
                <button
                  type="button"
                  onClick={() => setHeavyBagMode(true)}
                  disabled={Boolean(restoringSessionId)}
                  aria-pressed={heavyBagMode}
                  className={`btn disabled:cursor-not-allowed disabled:opacity-60 ${heavyBagMode ? '' : 'btn--ghost'}`}
                >
                  Full session
                </button>
                {heavyBagMode ? (
                  /* The checkbox was .sr-only inside a .btn label, so the
                     focus ring drew around a 1px box in the corner: keyboard
                     users could tab to it and see nothing move. It is a real
                     visible checkbox now, and "BG" -- which named nothing --
                     says what it does. */
                  <label className="btn btn--ghost flex cursor-pointer items-center gap-[var(--s2)]">
                    <input
                      type="checkbox"
                      checked={backgroundHeavyBag}
                      onChange={(event) => setBackgroundHeavyBag(event.target.checked)}
                      disabled={Boolean(restoringSessionId)}
                      className="h-[18px] w-[18px]"
                    />
                    Finish in background
                  </label>
                ) : null}
              </fieldset>
            ) : null}
            {onTheStool(<>
            <div {...hang('flex flex-col gap-[var(--s2)]', s.ask)}>
              {/* Was a single-line <input> with a placeholder for a label:
                  the label vanished the moment anyone typed, and a
                  three-sentence question scrolled sideways through a 220px
                  slot. A textarea that grows to two rows, Enter to send so
                  the habit still works, Shift+Enter for a new line. */}
              <label htmlFor="shadow-composer" className="t-label">
                Your question
              </label>
              <textarea
                id="shadow-composer"
                value={userInput}
                onChange={(e) => setUserInput(e.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    void handleSendMessage(event);
                  }
                }}
                disabled={Boolean(restoringSessionId)}
                rows={2}
                aria-describedby="shadow-composer-hint"
                placeholder="What do you need to know?"
                className="textarea w-full"
              />
              <p id="shadow-composer-hint" className="t-muted">
                Enter sends. Shift + Enter starts a new line.
              </p>
            </div>
            <div {...hang('flex flex-wrap justify-end gap-[var(--s3)]', s.send)}>
              <button
                type="submit"
                disabled={isLoading || Boolean(restoringSessionId) || !userInput.trim()}
                className="btn disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isLoading ? 'Asking…' : 'Ask SHADOW'}
              </button>
            </div>
            </>)}
          </form>
        </section>

        {/* MEM-1: what SHADOW remembers about this person, with Forget and
            Replace. Below the chat so the composer stays where it was. This
            return is reached only by a role that may chat; board gets the
            refusal above and never sends the read. */}
        <ShadowRememberedFacts />

      </div>
    </main>
  );
}

export default function ShadowChatPage() {
  return (
    <Suspense fallback={<main className="room room--night min-h-screen bg-[var(--hide-950)] text-[color:var(--bone-300)]"><div className="mx-auto flex min-h-screen max-w-5xl items-center justify-center border border-[color:var(--brass-900)] rounded-none px-6"><div className="text-center"><p className="t-eyebrow">SHADOW</p><h1 className="t-command mt-[var(--s3)]" style={{ fontSize: 'var(--t-lg)' }}>Loading scope</h1></div></div></main>}>
      <ShadowChatPageContent />
    </Suspense>
  );
}
