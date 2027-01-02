'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRoomLook } from '@/components/look/roomLook';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import { usePilotSession } from '@/components/usePilotSession';
import { apiBase } from '@/lib/apiBase';
import { formatGymDateShort, formatGymDateTime, formatGymDateTimeShort } from '@/src/lib/gymTime';
import { safeShadowUploadName } from '@/src/shared/shadowUploadName';
import { beginOlderRead, endOlderRead, findAddedRow, useFocusAfterOlder, type OlderGuard } from '@/src/lib/showOlderFocus';
import type { OrgMetrics } from '@/app/api/pilot/shadow/metrics/route';
import {
  interpretShadowFeedbackReviewResponse,
  isShadowFeedbackResolvable,
  selectShadowFeedbackReviewQueue,
} from '@/lib/shadowFeedbackReview';

import { useAnswerInSight } from '../answerInSight';
import { type Held, inPlace, useKeyboardOnRow } from '../heldRows';
import { INTAKE_IMPORT_OFFERED } from './importOffered';
import o from './HouseOrders.module.css';

// 'Classified' and 'Staged' were client-side theater with no backend state
// (audit AS-2): the real workflow is document review -> approve/reject ->
// import, so only statuses the backend can actually produce remain.
type IntakeStatus = 'Pending' | 'Approved' | 'Rejected' | 'Imported';
type BackendCaseStatus = 'pending_review' | 'approved' | 'rejected' | 'promoted';
type DataType =
  | 'System'
  | 'Command'
  | 'Workout'
  | 'Biometric'
  | 'Coach Note'
  | 'Video'
  | 'Athlete Check-In'
  | 'Parent Observation'
  | 'Board Document'
  | 'Policy Draft'
  | 'Incident Note'
  | 'Assessment Result'
  | 'File Intake';

type IntakeDestination =
  | 'Athlete Workspace'
  | 'Coach Workspace'
  | 'Parent Hub'
  | 'Admin Hub'
  | 'Board Hub'
  | 'Capability Registry'
  | 'Evidence Library'
  | 'Incident / Safety Log'
  | 'SHADOW Local State';

interface ConsoleLogEntry {
  id: string;
  timestamp: string;
  source: string;
  dataType: DataType;
  status: string;
  message: string;
  destination?: IntakeDestination;
}

interface IntakeItem {
  id: string;
  intakeCaseId: string;
  itemName: string;
  dataType: DataType;
  source: string;
  suggestedDestination: IntakeDestination;
  status: IntakeStatus;
  /** The case's own status as last read: what Approve and Reject send back as expected_status. */
  caseStatus: BackendCaseStatus;
  reviewNeeded: boolean;
  /** The server's own count of documents, athlete and event for the case. Plain text, never an input. */
  caseFacts: string;
  timestamp: string;
  lastUpdatedAt: string;
}

interface TelemetryEvent {
  timestamp: string;
  event:
    | 'file upload clicked'
    | 'quick add created'
    | 'command submitted'
    | 'item approved'
    | 'item rejected'
    | 'item imported'
    | 'feedback reviewed';
  payload: Record<string, unknown>;
}

interface ShadowUploadResponse {
  ok: boolean;
  intake_id: string;
  intake_case_id: string;
  intake_document_id: string;
  document_type: string;
  classification: string;
  routed_queue: string;
  review_status: string;
}

interface ReviewQueueApiResponse {
  ok: boolean;
  total?: number;
  queue: Array<{
    intake_case_id: string;
    status: BackendCaseStatus;
    /** The case's own status. The row shows it, the filter uses it, and Approve and Reject send it. */
    case_status?: BackendCaseStatus;
    summary: string;
    primary_athlete_id: string | null;
    created_at: string;
    updated_at: string;
    document_count: number;
    shadow_event_name?: string | null;
    shadow_event_at?: string | null;
  }>;
}

interface ShadowTelemetryApiResponse {
  ok: boolean;
  telemetry: Array<{
    shadow_telemetry_event_id: number;
    metric_name: string;
    actor_account_id: string | null;
    actor_role: string | null;
    dimensions: Record<string, unknown>;
    created_at: string;
  }>;
}

interface ShadowAuthorityApiResponse {
  ok: boolean;
  authority_checks: Array<{
    authority_check_id: number;
    action: string;
    allowed: boolean;
    reason: string;
    actor_role: string | null;
    created_at: string;
  }>;
}

interface ShadowFeedbackItem {
  feedback_id: number;
  account_id: string;
  role: string;
  helpful: boolean;
  rating: number | null;
  comment: string | null;
  outcome_signal: string | null;
  correlation_type: string | null;
  correlation_id: string | null;
  verification_state: 'unverified' | 'durable_client' | 'human_reviewed';
  human_review_required: boolean;
  created_at: string;
}

interface ShadowFeedbackApiResponse {
  ok: boolean;
  summary: {
    total_responses: number;
    helpful_count: number;
    satisfaction_rate: number;
    avg_rating: number | null;
  } | null;
  items: ShadowFeedbackItem[];
}

interface ShadowFeedbackReviewApiResponse {
  ok: boolean;
  decision?: 'approve' | 'reject';
  learningPromoted?: boolean;
  alreadyResolved?: boolean;
  retryable?: boolean;
  error?: string;
}

type QueueSort = 'newest' | 'oldest' | 'status';

// What a list on this console knows about its own last read. An empty array
// alone cannot say whether the read came back empty or did not come back, and
// every "none" sentence and count below is a claim only 'loaded' can make.
type ReadState = 'loading' | 'loaded' | 'unavailable';

const INTAKE_QUEUE_UNAVAILABLE =
  'The intake queue could not be loaded. The list is unavailable, not empty. Reload to retry.';
const INTAKE_QUEUE_LOADING = 'Loading intake queue…';

// The queue is read 25 cases at a time, newest first; a re-read after a write
// reads again as many as are on screen, up to the server's 200 per read.
const QUEUE_PAGE = 25;
const QUEUE_READ_CAP = 200;
const FILTER_TO_BACKEND: Record<IntakeStatus, BackendCaseStatus> = {
  Pending: 'pending_review',
  Approved: 'approved',
  Rejected: 'rejected',
  Imported: 'promoted',
};
// One deadline over the whole upload, its answer's body included. PDFs can be large.
const UPLOAD_DEADLINE_MS = 60_000;

type QueueEntry = ReviewQueueApiResponse['queue'][number];

function toQueueItem(entry: QueueEntry): IntakeItem {
  const athleteSuffix = entry.primary_athlete_id ? ` | Athlete: ${entry.primary_athlete_id}` : '';
  const eventSuffix = entry.shadow_event_name ? ` | Event: ${entry.shadow_event_name}` : '';
  // The case's own status, not the one derived from its latest event: a later
  // event (a document review) would make an approved or imported case read as
  // pending, and an Approve or Reject sent from it would be refused.
  const caseStatus = entry.case_status ?? entry.status;
  return {
    id: entry.intake_case_id,
    intakeCaseId: entry.intake_case_id,
    itemName: entry.summary,
    dataType: 'File Intake',
    source: 'SHADOW Upload',
    suggestedDestination: 'Admin Hub',
    status: fromBackendStatus(caseStatus),
    caseStatus,
    reviewNeeded: caseStatus === 'pending_review',
    caseFacts: `Documents in case: ${entry.document_count}${athleteSuffix}${eventSuffix}`,
    timestamp: entry.created_at,
    lastUpdatedAt: entry.updated_at,
  };
}

/** One read of the review projection. Good only with a 2xx and the list and total it promised. */
async function readQueuePage(body: Record<string, unknown>): Promise<{ items: IntakeItem[]; total: number }> {
  const response = await fetch(`${apiBase()}/api/pilot/shadow/review-projection`, {
    credentials: 'include',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = (await response.json().catch(() => null)) as (Partial<ReviewQueueApiResponse> & { error?: string }) | null;
  // `{ ok: false, queue: [] }` and `{ ok: true }` are both a read that
  // did not come back, not an empty queue.
  if (!response.ok || payload?.ok !== true || !Array.isArray(payload.queue) || typeof payload.total !== 'number') {
    throw new Error(payload?.error || 'Failed to load review queue');
  }
  return { items: payload.queue.map(toQueueItem), total: payload.total };
}

// The authority stream is the gym's and refuses the platform owner
// (OD-2026-10-10-004 ruling 3), so it is asked for only when the caller says so.
function readShadowOperationalStreams(includeAuthority: boolean) {
  return Promise.all([
    fetch(`${apiBase()}/api/pilot/shadow/telemetry`, {
      credentials: 'include',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ limit: 40 }),
    }),
    includeAuthority
      ? fetch(`${apiBase()}/api/pilot/shadow/authority`, {
        credentials: 'include',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ limit: 40 }),
      })
      : Promise.resolve(null),
  ]);
}

const DESTINATION_OPTIONS: IntakeDestination[] = [
  'Athlete Workspace',
  'Coach Workspace',
  'Parent Hub',
  'Admin Hub',
  'Board Hub',
  'Capability Registry',
  'Evidence Library',
  'Incident / Safety Log',
  'SHADOW Local State',
];

// Upload, case review-action, document review, and feedback promotion are all
// organization-scoped writes whose routes admit only an organization admin or
// coach. A platform owner gathers data here and reads every projection, so the
// refusal is stated on the control instead of arriving as a 403 that reads like
// a bug.
const INTAKE_WRITE_REFUSAL =
  'Read-only in a platform-owner session: SHADOW intake and review actions belong to gym admins and coaches.';

function newId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now()}-fallback-id`;
}

interface CaseDocumentRow {
  intake_document_id: string;
  document_type: string;
  file_name: string;
  metadata: Record<string, unknown> | null;
}

type DocumentReviewState = 'clean' | 'quarantined' | 'unreviewed';

// Mirrors isIntakeDocumentReadyForReview server-side: 'clean' here means the
// document satisfies the states case approval checks.
function documentReviewState(metadata: Record<string, unknown> | null | undefined): DocumentReviewState {
  if (!metadata) return 'unreviewed';
  if (metadata.security_state === 'quarantined') return 'quarantined';
  if (
    (metadata.security_state === 'clean' || metadata.quarantine_status === 'clean')
    && metadata.extraction_state === 'ready_for_review'
  ) {
    return 'clean';
  }
  return 'unreviewed';
}

// Law 3: document security verdicts ride the badge ladder — a glyph plus an
// uppercase label, never colour alone. Clean is a cleared outcome;
// quarantined and unreviewed are restricted (a quarantined file is not a
// medical stop, OW25-48 A), and the word tells them apart.
function reviewStateBadge(state: DocumentReviewState): { rung: string; glyph: string } {
  if (state === 'clean') return { rung: 'badge--cleared', glyph: '✓' };
  if (state === 'quarantined') return { rung: 'badge--restricted', glyph: '▲' };
  return { rung: 'badge--restricted', glyph: '▲' };
}

/** What went wrong with a row, by the row's id, and what that row is called where it is said away from it. */
type RowErrors = Record<string, { readonly name: string; readonly text: string }>;
const without = <T,>(record: Record<string, T>, id: string): Record<string, T> => Object.fromEntries(Object.entries(record).filter(([one]) => one !== id));

/** The new look's word on the row it is about. */
function RowError({ about, errors, answered }: { readonly about: string; readonly errors: RowErrors; readonly answered: (said: HTMLElement | null) => void }) {
  const said = errors[about];
  if (!said) return null;
  return <p ref={answered} data-about={about} role="alert" className={`alert alert--warning ${o.told}`}><span className="alert-icon">▲</span><span className="alert-msg">{said.text}</span></p>;
}

/** The same, once its row is no longer listed: over the list, with the row's name before it. */
function UnlistedErrors({ errors, listed }: { readonly errors: RowErrors; readonly listed: readonly string[] }) {
  return Object.entries(errors).filter(([id]) => !listed.includes(id)).map(([id, said]) => (
    <p key={id} role="alert" className={`alert alert--warning ${o.told}`}><span className="alert-icon">▲</span><span className="alert-msg">{said.name}: {said.text}</span></p>
  ));
}

// Per-case document security review: every uploaded file must be opened and
// attested clean by a human before case approval unblocks. This panel is that
// workflow -- open the document (short-lived signed link), then record the
// verdict. Approval stays refused server-side while any document is
// unreviewed or quarantined.
function CaseDocumentsPanel({ intakeCaseId }: { intakeCaseId: string }) {
  const [expanded, setExpanded] = useState(false);
  const [documents, setDocuments] = useState<CaseDocumentRow[]>([]);
  const [loading, setLoading] = useState(false);
  const glass = useRoomLook('shadowDesk') === 'new';
  const { pressed, answered } = useAnswerInSight();
  /** The documents whose press is out: more than one can be, and each waits for its own answer. */
  const [busyDocumentIds, setBusyDocumentIds] = useState<readonly string[]>([]);
  const [error, setError] = useState('');
  /** The new look says what went wrong with a document on that document. */
  const [documentErrors, setDocumentErrors] = useState<RowErrors>({});
  function documentPressed(id: string) {
    pressed(id);
    setBusyDocumentIds((current) => [...current, id]);
    setError('');
    setDocumentErrors((current) => without(current, id));
  }
  function documentFailed(id: string, name: string, text: string) {
    setDocumentErrors((current) => ({ ...current, [id]: { name, text } }));
    if (!glass) setError(text);
  }
  const documentAnswered = (id: string) => setBusyDocumentIds((current) => current.filter((one) => one !== id));

  async function loadDocuments() {
    setLoading(true);
    setError('');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/intake/cases/get`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ intake_case_id: intakeCaseId }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.found) {
        throw new Error(payload?.error || 'Failed to load case documents');
      }
      setDocuments((payload.aggregate?.documents ?? []) as CaseDocumentRow[]);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Failed to load case documents');
    } finally {
      setLoading(false);
    }
  }

  async function handleToggle() {
    const next = !expanded;
    setExpanded(next);
    if (next && documents.length === 0) {
      await loadDocuments();
    }
  }

  async function handleOpenDocument(intakeDocumentId: string, name: string) {
    documentPressed(intakeDocumentId);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/intake/document-link`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ intake_document_id: intakeDocumentId }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.ok) {
        throw new Error(payload?.error || 'Failed to issue document link');
      }
      window.open(payload.url as string, '_blank', 'noopener');
    } catch (linkError) {
      documentFailed(intakeDocumentId, name, linkError instanceof Error ? linkError.message : 'Failed to issue document link');
    } finally {
      documentAnswered(intakeDocumentId);
    }
  }

  async function handleReviewDocument(intakeDocumentId: string, name: string, decision: 'clean' | 'quarantined') {
    documentPressed(intakeDocumentId);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/intake/document-review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ intake_document_id: intakeDocumentId, decision }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.ok) {
        throw new Error(payload?.error || 'Failed to record document review');
      }
      await loadDocuments();
    } catch (reviewError) {
      documentFailed(intakeDocumentId, name, reviewError instanceof Error ? reviewError.message : 'Failed to record document review');
    } finally {
      documentAnswered(intakeDocumentId);
    }
  }

  return (
    <div className={glass ? o.documents : 'mt-[var(--s4)] border-t border-[color:rgb(var(--brass-400-rgb)_/_.28)] pt-[var(--s4)]'}>
      <button
        type="button"
        onClick={() => void handleToggle()}
        className="btn--lever"
        aria-expanded={expanded}
      >
        {expanded ? 'Hide Document Security Review' : 'Document Security Review'}
      </button>
      {expanded ? (
        <div className="mt-2 space-y-2">
          {loading ? <p className="t-muted">Loading documents…</p> : null}
          {error ? <p role="alert" className="alert alert--warning"><span className="alert-icon">▲</span><span className="alert-msg">{error}</span></p> : null}
          {!loading && documents.length === 0 && !error ? (
            <p className="t-muted">No documents on this case.</p>
          ) : null}
          {documents.map((doc) => {
            const state = documentReviewState(doc.metadata);
            const busy = busyDocumentIds.includes(doc.intake_document_id);
            return (
              <div
                key={doc.intake_document_id}
                data-row={glass ? '' : undefined}
                className={glass ? o.document : 'flex flex-wrap items-center gap-[var(--s3)] border border-[color:var(--hide-700)] bg-[var(--hide-900)] p-[var(--s3)] text-[length:var(--t-xs)] text-[color:var(--bone-200)]'}
              >
                <span className={glass ? `t-data ${o.filed}` : 't-data min-w-0 flex-1 truncate'}>{doc.file_name}</span>
                <span className={`badge ${reviewStateBadge(state).rung}`}>
                  <i>{reviewStateBadge(state).glyph}</i>{state}
                </span>
                <button
                  type="button"
                  onClick={() => void handleOpenDocument(doc.intake_document_id, doc.file_name)}
                  disabled={busy}
                  className="btn--lever"
                >
                  Open
                </button>
                <button
                  type="button"
                  onClick={() => void handleReviewDocument(doc.intake_document_id, doc.file_name, 'clean')}
                  disabled={busy}
                  className="btn--lever"
                >
                  Mark Clean
                </button>
                <button
                  type="button"
                  onClick={() => void handleReviewDocument(doc.intake_document_id, doc.file_name, 'quarantined')}
                  disabled={busy}
                  className="btn--lever"
                >
                  Quarantine
                </button>
                {glass ? <RowError about={doc.intake_document_id} errors={documentErrors} answered={answered} /> : null}
              </div>
            );
          })}
          <p className="t-muted">
            Open each document before marking it clean. Case approval stays blocked until every document is reviewed clean; quarantining any document keeps the case unapprovable.
          </p>
        </div>
      ) : null}
    </div>
  );
}

function nowIso(): string {
  return new Date().toISOString();
}

// The server said no to a Promote (a 4xx reply carrying its own words).
class PromoteRefusal extends Error {}
// The server said no to an Approve or a Reject (a 4xx reply carrying its own words).
class ReviewRefusal extends Error {}
// A 5xx or a dropped connection: the server may or may not have acted.
class ResultUnknown extends Error {}
// The server accepted, but the queue could not be read again to show it.
class ReadbackFailed extends Error {}

const STATUS_WORDS: Record<IntakeStatus, string> = {
  Pending: 'Pending review',
  Approved: 'Approved',
  Rejected: 'Rejected',
  Imported: 'Imported',
};

type RowAction = 'approve' | 'reject' | 'promote';
/** A case that was pressed, and what the server made of it once it has said so. */
type HeldCase = Held<IntakeItem> & {
  readonly result: { readonly status: IntakeStatus; readonly text: string } | null;
  /** It left the list while somebody was writing its Notes: it stays, with them, as long as it is held. */
  readonly kept?: boolean;
};
const DONE = { APPROVE: 'Approved', REJECT: 'Rejected', IMPORT: 'Imported' } as const;


const NOTES_NEEDED = 'To promote, set Notes to a valid JSON promotion payload.';

/** What the record shows after a result that is not known. Approved after a Promote means not imported yet. */
function recordSays(action: RowAction, status: IntakeStatus | null): string {
  if (status === null) return 'The record no longer lists this case.';
  if (action === 'promote' && status === 'Approved') {
    return 'The record shows Approved, which means it was not imported yet.';
  }
  return `The record shows ${STATUS_WORDS[status]}.`;
}

function parsePromotionPayloadFromNotes(notes: string): Record<string, unknown> | null {
  const trimmed = notes.trim();
  if (!trimmed.startsWith('{')) {
    return null;
  }

  try {
    return JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return null;
  }
}

// Law 3: intake status is a queue outcome on the badge ladder — pending
// awaits review (restricted), approved is cleared, rejected is restricted
// with its word (not a medical stop, OW25-48 A), and imported is tracked
// downstream (monitor). Glyph + label, never colour alone.
function statusBadge(status: IntakeStatus): { rung: string; glyph: string } {
  if (status === 'Pending') return { rung: 'badge--restricted', glyph: '▲' };
  if (status === 'Approved') return { rung: 'badge--cleared', glyph: '✓' };
  if (status === 'Rejected') return { rung: 'badge--restricted', glyph: '▲' };
  return { rung: 'badge--monitor', glyph: '◉' };
}

function toDestination(value: string): IntakeDestination {
  return DESTINATION_OPTIONS.includes(value as IntakeDestination)
    ? (value as IntakeDestination)
    : 'SHADOW Local State';
}

function fromBackendStatus(status: 'pending_review' | 'approved' | 'rejected' | 'promoted'): IntakeStatus {
  if (status === 'approved') return 'Approved';
  if (status === 'rejected') return 'Rejected';
  if (status === 'promoted') return 'Imported';
  return 'Pending';
}

/**
 * The room's own instrument face. `.gauge` shipped in ppbf.css drawing exactly
 * what this room's Feel line says -- telemetry -- and had zero consumers here.
 *
 * No `.gauge-arc`: ppbf.css limits the red band to readings with a genuine
 * danger threshold, and nothing server-side defines one for a filter rate,
 * an effectiveness score, or a satisfaction rate. A null reading draws no
 * needle rather than parking it at zero and reporting a measurement nobody
 * took.
 */
function RateGauge({
  caption,
  percent,
  noReading = 'Unavailable',
}: {
  readonly caption: string;
  readonly percent: number | null;
  /* What the face says with no reading. "Unavailable" unless the route said
     why there is none (F-024). */
  readonly noReading?: string;
}) {
  const known = percent != null && Number.isFinite(percent);
  const clamped = known ? Math.min(Math.max(percent, 0), 100) : 0;
  return (
    <div className="gauge">
      <div className="gauge-bezel">
        <div className="gauge-face">
          <div className="gauge-ticks" />
          {known ? (
            <div className="gauge-needle" style={{ ['--deg' as string]: `${clamped * 1.8 - 90}deg` }} />
          ) : null}
          <div className="gauge-hub" />
        </div>
      </div>
      <div className="gauge-cap">{caption}</div>
      <div className="gauge-val">{known ? `${clamped.toFixed(1)}%` : noReading}</div>
    </div>
  );
}

function renderMetricsPanel(
  growthMetrics: OrgMetrics | null,
  metricsLoading: boolean,
  metricsError: string,
  glass: boolean,
) {
  return (
    <section className={glass ? `${o.order} ${o.wide}` : 'mat-leather col-span-full rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s4)]'} data-paper={glass ? '' : undefined}>
      <div className={glass ? o.head : 'mb-3 flex items-center justify-between'}>
        <p className="t-eyebrow">SHADOW Intelligence — Last 30 Days</p>
        {metricsLoading && <span className="t-muted">Loading…</span>}
      </div>
      {growthMetrics ? (
        <div className="space-y-[var(--s4)]">
          {/* Rate readings on the room's instrument face, counts on .stat.
              Both shipped in ppbf.css with no consumer in this room at all,
              while the console hand-rolled the same centred tile twice. */}
          <div className={glass ? o.dials : 'flex flex-wrap gap-[var(--s4)]'}>
            <RateGauge
              caption="Filter Rate"
              percent={growthMetrics.growth.filterRate != null ? growthMetrics.growth.filterRate * 100 : null}
            />
            <RateGauge
              caption="Effectiveness"
              percent={growthMetrics.effectiveness.avgRecommendationScore}
              /* The route's reason for a null score is that no outcome was
                 reviewed by a person this period, which is a fact about the
                 period, not a failed read (metrics/route.ts). */
              noReading={
                growthMetrics.effectiveness.unavailableReasons?.avgRecommendationScore === 'NO_HUMAN_REVIEWED_OUTCOMES_IN_PERIOD'
                  ? 'No reviewed outcomes yet'
                  : 'Unavailable'
              }
            />
          </div>
          <div className={glass ? o.figures : 'grid grid-cols-2 gap-[var(--s3)] sm:grid-cols-3 lg:grid-cols-6'}>
            {([
              ['Interactions', growthMetrics.growth.totalInteractions],
              // AVG(rating) on the feedback rows, not a percentage -- so it is
              // a figure, not a dial.
              ['Avg Satisfaction', growthMetrics.growth.avgSatisfaction != null ? growthMetrics.growth.avgSatisfaction.toFixed(2) : '—'],
              ['Reviewed Outcomes', growthMetrics.growth.reviewedOutcomes],
              ['Research Created', growthMetrics.growth.researchRequirementsCreated],
              ['Research Closed', growthMetrics.growth.researchRequirementsClosed],
              // Rows added to the Library's sources; nothing detects patterns.
              ['New Library Sources', growthMetrics.growth.newLibrarySources],
            ] as [string, string | number][]).map(([label, value]) => (
              <div key={label} className="stat">
                <span className="stat-label">{label}</span>
                <span className="stat-val">{value}</span>
              </div>
            ))}
          </div>
        </div>
      ) : metricsError ? (
        // "Metrics unavailable" was shown for a failed load, a forbidden load
        // and a genuinely empty organization alike, so the one panel that could
        // not explain itself was also the one most likely to be refused: this
        // endpoint is admin-only, while five of the console's other panels
        // admit coaches. A coach saw an unexplained blank here and working
        // panels beside it.
        <p role="status" className="alert alert--warning"><span className="alert-icon">▲</span><span className="alert-msg">{metricsError}</span></p>
      ) : glass && metricsLoading ? null : (
        <p className="t-muted">Metrics unavailable</p>
      )}
    </section>
  );
}

/**
 * Human review gate for the SHADOW learning loop.
 *
 * Feedback is written at `durable_client` and is deliberately never learned
 * from until a human approves it here. Approving calls PATCH
 * /api/pilot/shadow/feedback, which is the only path that runs
 * `processLearningSignal` (profile facts, communication style, effectiveness
 * metrics, research requirements). Without this panel the queue has no exit.
 */
type ActivationModeValue = 'disabled' | 'observation' | 'enabled';

interface UnlockThresholdRow {
  featureKey: string;
  metricKey: string;
  minValue: number;
  activationMode: ActivationModeValue;
  description: string;
}

interface UnlockStatusRow {
  unlocked: boolean;
  activationMode: ActivationModeValue;
  satisfied: boolean;
  implemented: boolean;
  measuredPerformance: number | null;
  currentValue: number;
  thresholdValue: number;
}

// What each counter actually counts. The raw keys read as more than they are:
// org_labeled_training_examples is human-reviewed feedback events that carry a
// message id -- every one does, so it is the same number as
// org_recommendation_outcomes -- and nothing turns them into training data.
const UNLOCK_METRIC_LABELS: Record<string, string> = {
  user_high_quality_interactions: 'Your helpful ratings',
  org_recommendation_outcomes: 'Reviewed feedback (gym)',
  org_resolved_scout_reports: 'Completed scout reports',
  org_labeled_training_examples: 'Reviewed feedback with a message (not training data)',
};

const NOT_BUILT_REASONS: Record<string, string> = {
  fine_tuning_pipeline: 'Not built: the app has no fine-tuning code.',
  aggressive_research_generation: 'Not built: nothing in the app sends the signals this widens (ignored advice, session ended).',
};

// What turning a feature on changes that its counter does not show
// (Overwatch 2026-10-17, lane L46: Library proposals and the concern list).
const FEATURE_BEHAVIOUR_NOTES: Record<string, string> = {
  auto_library_updates: 'With proposals on, a pending promote can keep a topic off the concern list until a curator acts.',
};

function yesNo(value: boolean): string {
  return value ? 'yes' : 'no';
}

type UnlockAdminRow = UnlockThresholdRow & { status: UnlockStatusRow | null };

interface LibraryReviewFlag {
  flag_id: string;
  topic: string;
  latest_outcome_signal: string | null;
  outcome_signal: string | null;
  user_note: string | null;
  flag_count: number;
  last_flagged_at: string;
}

// The other half of the learning loop's library flags: negative outcomes on
// cited answers upsert a pending flag per topic, and until this panel existed
// no surface showed them and nothing could settle one -- the "concerned
// topics" metric could only grow. A verdict here is terminal for the current
// flag; new negative feedback on the same topic reopens it as pending.
function LibraryReviewFlagsPanel() {
  const [flags, setFlags] = useState<LibraryReviewFlag[]>([]);
  const [loading, setLoading] = useState(true);
  // `error` also carries a failed verdict, so it cannot say whether the count
  // in the heading was read.
  const [flagsRead, setFlagsRead] = useState<ReadState>('loading');
  const glass = useRoomLook('shadowDesk') === 'new';
  const { pressed, answered } = useAnswerInSight();
  const [busyFlagIds, setBusyFlagIds] = useState<readonly string[]>([]);
  const [error, setError] = useState('');
  /** The new look says a refused verdict on the flag that was refused. */
  const [flagErrors, setFlagErrors] = useState<RowErrors>({});
  /** New look: each flag that was pressed in its place, with the verdict on it once that is taken. */
  const [heldFlags, setHeldFlags] = useState<Record<string, Held<LibraryReviewFlag> & { readonly verdict: string | null }>>({});
  const flagList = useRef<HTMLElement>(null);
  /** Two verdicts can be out, and each reads the list again: only the newest read is believed. */
  const flagsReadSeq = useRef(0);

  const loadFlags = useCallback(async () => {
    flagsReadSeq.current += 1;
    const seq = flagsReadSeq.current;
    setLoading(true);
    setError('');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/shadow/library/review-flags?state=pending`, {
        credentials: 'include',
      });
      const payload = await response.json().catch(() => null);
      // Both halves: the application's own ok, and the list actually being
      // there. `{ ok: true }` with no list is not "no flags".
      if (!response.ok || payload?.ok !== true || !Array.isArray(payload.flags)) {
        throw new Error(payload?.error || 'Failed to load library review flags');
      }
      if (seq !== flagsReadSeq.current) return;
      const listed = payload.flags as LibraryReviewFlag[];
      setFlags(listed);
      // One that is listed again after its verdict is open again.
      setHeldFlags((current) => Object.fromEntries(Object.entries(current).filter(([id, one]) => one.verdict === null || !listed.some((flag) => flag.flag_id === id))));
      setFlagsRead('loaded');
    } catch (loadError) {
      if (seq !== flagsReadSeq.current) return;
      setError(loadError instanceof Error ? loadError.message : 'Failed to load library review flags');
      setFlagsRead('unavailable');
    } finally {
      if (seq === flagsReadSeq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadFlags();
  }, [loadFlags]);

  const laidFlags = inPlace(flags, (flag) => flag.flag_id, heldFlags, (id) => heldFlags[id].verdict !== null || busyFlagIds.includes(id) || id in flagErrors);
  useKeyboardOnRow(flagList, laidFlags.filter((one) => heldFlags[one.id]?.verdict).map((one) => one.id));

  async function handleVerdict(flag: LibraryReviewFlag, reviewState: 'resolved' | 'rejected') {
    const { flag_id: flagId, topic } = flag;
    pressed(flagId);
    if (glass) setHeldFlags((current) => ({ ...current, [flagId]: { row: flag, order: laidFlags.map((one) => one.id), verdict: null } }));
    setBusyFlagIds((current) => [...current, flagId]);
    setError('');
    setFlagErrors((current) => without(current, flagId));
    try {
      const response = await fetch(`${apiBase()}/api/pilot/shadow/library/review-flags`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ flag_id: flagId, review_state: reviewState }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.ok) {
        throw new Error(payload?.error || 'Failed to record verdict');
      }
      setHeldFlags((current) => (current[flagId] ? { ...current, [flagId]: { ...current[flagId], verdict: reviewState === 'resolved' ? 'Resolved' : 'Rejected' } } : current));
      await loadFlags();
    } catch (verdictError) {
      const text = verdictError instanceof Error ? verdictError.message : 'Failed to record verdict';
      setFlagErrors((current) => ({ ...current, [flagId]: { name: topic, text } }));
      if (!glass) setError(text);
    } finally {
      setBusyFlagIds((current) => current.filter((one) => one !== flagId));
    }
  }

  return (
    <section ref={flagList} className={glass ? o.order : 'mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s4)]'} data-paper={glass ? '' : undefined}>
      <div className={glass ? o.head : 'flex items-center justify-between gap-2'}>
        <div>
          <p className="t-eyebrow">Library Quality</p>
          <h3 className="t-command mt-[var(--s2)]" style={{ fontSize: 'var(--t-lg)' }}>
            {flagsRead === 'loaded' ? `Review Flags (${flags.length})` : 'Review Flags'}
          </h3>
        </div>
        <button
          type="button"
          onClick={() => { setFlagErrors({}); setHeldFlags((current) => Object.fromEntries(Object.entries(current).filter(([id]) => busyFlagIds.includes(id)))); void loadFlags(); }}
          className="btn--lever"
        >
          Refresh
        </button>
      </div>
      <p className="t-muted mt-[var(--s2)]">
        Topics flagged by negative feedback on cited answers. Resolve after checking the underlying Library evidence; reject if the flag is noise. New negative feedback reopens a settled topic.
      </p>
      <div className="mt-3 space-y-2">
        {loading ? <p className="t-muted">Loading flags…</p> : null}
        {error ? <p role="alert" className="alert alert--warning"><span className="alert-icon">▲</span><span className="alert-msg">{error}</span></p> : null}
        {glass ? <UnlistedErrors errors={flagErrors} listed={laidFlags.map((one) => one.id)} /> : null}
        {laidFlags.map(({ row: flag, gone }) => {
          const busy = busyFlagIds.includes(flag.flag_id);
          const verdict = heldFlags[flag.flag_id]?.verdict;
          return (
            <div key={flag.flag_id} data-row-key={glass ? flag.flag_id : undefined} tabIndex={glass ? -1 : undefined} className={glass ? o.item : 'border border-[color:var(--hide-700)] bg-[var(--hide-900)] p-[var(--s4)] text-[length:var(--t-xs)] text-[color:var(--bone-200)]'}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold">{flag.topic}</span>
                <span className="badge badge--restricted">
                  <i>▲</i>{flag.latest_outcome_signal ?? flag.outcome_signal ?? 'negative outcome'}
                </span>
                <span className="t-muted font-mono">
                  ×{flag.flag_count} · last {formatGymDateShort(flag.last_flagged_at) ?? flag.last_flagged_at}
                </span>
                {verdict || gone ? null : (
                <span className={glass ? o.verdicts : 'ml-auto flex gap-2'}>
                  <button
                    type="button"
                    onClick={() => void handleVerdict(flag, 'resolved')}
                    disabled={busy}
                    className="btn--lever"
                  >
                    Resolve
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleVerdict(flag, 'rejected')}
                    disabled={busy}
                    className="btn--lever"
                  >
                    Reject
                  </button>
                </span>
                )}
              </div>
              {flag.user_note ? (
                <p className="t-muted mt-[var(--s3)]">&ldquo;{flag.user_note}&rdquo;</p>
              ) : null}
              {verdict ? <p ref={answered} data-about={flag.flag_id} role="status" className={o.noted}>{verdict}</p> : null}
              {glass ? <RowError about={flag.flag_id} errors={flagErrors} answered={answered} /> : null}
            </div>
          );
        })}
        {!loading && !error && flags.length === 0 ? (
          <p className="t-muted">No pending flags. The Library has no unreviewed negative-outcome reports.</p>
        ) : null}
      </div>
    </section>
  );
}

// Feature unlock thresholds (audit E1). The GET/POST endpoint has existed and
// worked for months with ZERO client callers, so activation mode was
// unreachable: three of the four features ship in observation/disabled, which
// means `unlocked = activationMode === 'enabled' && satisfied` can never be
// true for them no matter how high the counter climbs. #123 stopped the UI
// promising those unlocks; this is the other half -- the surface that can
// actually grant one.
//
// The panel states the REASON a feature is locked, because "counter not met"
// and "cannot ever unlock in this mode" are different facts and conflating
// them is what made the old banners dishonest.
function FeatureUnlockPanel() {
  const [rows, setRows] = useState<UnlockAdminRow[]>([]);
  const [loading, setLoading] = useState(true);
  const glass = useRoomLook('shadowDesk') === 'new';
  const { pressed, answered } = useAnswerInSight();
  const [busyFeatureKeys, setBusyFeatureKeys] = useState<readonly string[]>([]);
  const [error, setError] = useState('');
  /** The new look says a refused Save on the feature that was refused. */
  const [saveErrors, setSaveErrors] = useState<RowErrors>({});
  const thresholdsSeq = useRef(0);
  /** Only what was typed, box by box: a box nobody typed in shows what the server holds, and Save sends that. */
  const [drafts, setDrafts] = useState<Record<string, { minValue?: string; activationMode?: ActivationModeValue }>>({});

  // After a Save the new look keeps what was typed meanwhile, on the other features and on this one: only what was
  // sent gives way to what the server holds. Refresh reads everything over, as it always has.
  const loadThresholds = useCallback(async (saved?: { featureKey: string; minValue: string; activationMode: ActivationModeValue }) => {
    thresholdsSeq.current += 1;
    const seq = thresholdsSeq.current;
    setLoading(true);
    setError('');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/shadow/unlocks`, {
        credentials: 'include',
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.ok) {
        throw new Error(payload?.error || 'Failed to load feature thresholds');
      }
      if (seq !== thresholdsSeq.current) return;
      const thresholds = (payload.thresholds ?? []) as UnlockThresholdRow[];
      const features = (payload.state?.features ?? {}) as Record<string, UnlockStatusRow>;
      const merged: UnlockAdminRow[] = thresholds.map((threshold) => ({
        ...threshold,
        status: features[threshold.featureKey] ?? null,
      }));
      setRows(merged);
      setDrafts((typed) => (!glass || saved === undefined ? {} : Object.fromEntries(merged.map((row) => {
        const { minValue, activationMode } = typed[row.featureKey] ?? {};
        const sent = saved.featureKey === row.featureKey ? saved : undefined;
        return [row.featureKey, {
          ...(minValue !== undefined && minValue !== sent?.minValue && minValue !== String(row.minValue) ? { minValue } : {}),
          ...(activationMode !== undefined && activationMode !== sent?.activationMode && activationMode !== row.activationMode ? { activationMode } : {}),
        }];
      }))));
    } catch (loadError) {
      if (seq !== thresholdsSeq.current) return;
      setError(loadError instanceof Error ? loadError.message : 'Failed to load feature thresholds');
    } finally {
      if (seq === thresholdsSeq.current) setLoading(false);
    }
  }, [glass]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadThresholds();
  }, [loadThresholds]);

  async function handleSave(row: UnlockAdminRow) {
    const draft = { minValue: String(row.minValue), activationMode: row.activationMode, ...drafts[row.featureKey] };
    const parsedMinValue = Number.parseInt(draft.minValue, 10);
    const refuse = (text: string) => {
      setSaveErrors((current) => ({ ...current, [row.featureKey]: { name: row.featureKey, text } }));
      if (!glass) setError(text);
    };
    pressed(row.featureKey);
    setSaveErrors((current) => without(current, row.featureKey));
    if (!Number.isFinite(parsedMinValue) || parsedMinValue < 0) {
      refuse(`Threshold for ${row.featureKey} must be a whole number of 0 or more.`);
      return;
    }

    setBusyFeatureKeys((current) => [...current, row.featureKey]);
    setError('');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/shadow/unlocks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          featureKey: row.featureKey,
          metricKey: row.metricKey,
          minValue: parsedMinValue,
          activationMode: draft.activationMode,
          description: row.description,
        }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.ok) {
        throw new Error(payload?.error || 'Failed to save threshold');
      }
      await loadThresholds({ featureKey: row.featureKey, minValue: draft.minValue, activationMode: draft.activationMode });
    } catch (saveError) {
      refuse(saveError instanceof Error ? saveError.message : 'Failed to save threshold');
    } finally {
      setBusyFeatureKeys((current) => current.filter((one) => one !== row.featureKey));
    }
  }

  return (
    <section className={glass ? o.order : 'mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s4)]'} data-paper={glass ? '' : undefined}>
      <div className={glass ? o.head : 'flex items-center justify-between gap-2'}>
        <div>
          <p className="t-eyebrow">Capability Governance</p>
          <h3 className="t-command mt-[var(--s2)]" style={{ fontSize: 'var(--t-lg)' }}>Feature Unlock Thresholds</h3>
        </div>
        <button
          type="button"
          onClick={() => { setSaveErrors({}); void loadThresholds(); }}
          className="btn--lever"
        >
          Refresh
        </button>
      </div>
      <p className="t-muted mt-[var(--s2)]">
        A feature unlocks only when the app has code for it, its activation mode is <span className="font-mono">enabled</span> AND its counter has reached the threshold. In <span className="font-mono">observation</span> or <span className="font-mono">disabled</span>, the counter is tracked but the feature can never unlock — raising it changes nothing.
      </p>
      <div className="mt-3 space-y-2">
        {loading ? <p className="t-muted">Loading thresholds…</p> : null}
        {error ? <p role="alert" className="alert alert--warning"><span className="alert-icon">▲</span><span className="alert-msg">{error}</span></p> : null}
        {glass ? <UnlistedErrors errors={saveErrors} listed={rows.map((row) => row.featureKey)} /> : null}
        {rows.map((row) => {
          const busy = busyFeatureKeys.includes(row.featureKey);
          const draft = { minValue: String(row.minValue), activationMode: row.activationMode, ...drafts[row.featureKey] };
          const status = row.status;
          const dirty = draft.minValue !== String(row.minValue) || draft.activationMode !== row.activationMode;
          // Why it is locked, stated separately: a counter that is met but
          // gated by mode is a different fact from one that is not met.
          // A feature with no code behind it is the first reason, because no
          // mode or counter can turn it on.
          const lockReason = status?.unlocked
            ? null
            : status && !status.implemented
              ? NOT_BUILT_REASONS[row.featureKey] ?? 'Not built.'
              : row.activationMode !== 'enabled'
                ? `Cannot unlock: activation mode is '${row.activationMode}'.`
                : 'Counter has not reached the threshold.';

          return (
            <div key={row.featureKey} data-row={glass ? '' : undefined} className={glass ? o.item : 'border border-[color:var(--hide-700)] bg-[var(--hide-900)] p-[var(--s4)] text-[length:var(--t-xs)] text-[color:var(--bone-200)]'}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold">{row.featureKey}</span>
                <span className={`badge ${status?.unlocked ? 'badge--cleared' : 'badge--restricted'}`}>
                  <i>{status?.unlocked ? '✓' : '▲'}</i>{status?.unlocked ? 'unlocked' : 'locked'}
                </span>
                <span className="t-muted" title={row.metricKey}>
                  {UNLOCK_METRIC_LABELS[row.metricKey] ?? row.metricKey}
                </span>
              </div>
              {status ? (
                <p className="mt-[var(--s2)]">
                  Enough data: {yesNo(status.satisfied)} ({status.currentValue} / {status.thresholdValue})
                  {' · '}Built: {yesNo(status.implemented)}
                  {' · '}On: {yesNo(status.unlocked)}
                  {' · '}Measured: {status.measuredPerformance == null ? 'not measured' : status.measuredPerformance}
                </p>
              ) : null}
              <p className="t-muted mt-[var(--s3)]">{row.description}</p>
              {FEATURE_BEHAVIOUR_NOTES[row.featureKey] ? (
                <p className="t-muted mt-[var(--s2)]">{FEATURE_BEHAVIOUR_NOTES[row.featureKey]}</p>
              ) : null}
              {lockReason ? (
                <p className="mt-[var(--s2)] text-[length:var(--t-xs)] text-[color:var(--bone-300)]"><span aria-hidden>▲</span> {lockReason}</p>
              ) : null}
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <label className="t-label flex items-center gap-[var(--s2)]">
                  Mode
                  <select
                    value={draft.activationMode}
                    onChange={(event) => setDrafts((previous) => ({
                      ...previous,
                      [row.featureKey]: { ...previous[row.featureKey], activationMode: event.target.value as ActivationModeValue },
                    }))}
                    className={glass ? `select ${o.mode}` : 'select w-auto'}
                  >
                    <option value="disabled">disabled</option>
                    <option value="observation">observation</option>
                    <option value="enabled">enabled</option>
                  </select>
                </label>
                <label className="t-label flex items-center gap-[var(--s2)]">
                  Threshold
                  <input
                    type="number"
                    min={0}
                    step={1}
                    value={draft.minValue}
                    onChange={(event) => setDrafts((previous) => ({
                      ...previous,
                      [row.featureKey]: { ...previous[row.featureKey], minValue: event.target.value },
                    }))}
                    className={glass ? `input ${o.figure}` : 'input w-24'}
                  />
                </label>
                <button
                  type="button"
                  onClick={() => void handleSave(row)}
                  disabled={busy || !dirty}
                  className="btn--lever"
                >
                  {busy ? 'Saving…' : 'Save'}
                </button>
              </div>
              {glass ? <RowError about={row.featureKey} errors={saveErrors} answered={answered} /> : null}
            </div>
          );
        })}
        {!loading && !error && rows.length === 0 ? (
          <p className="t-muted">No feature thresholds returned.</p>
        ) : null}
      </div>
    </section>
  );
}

/** A review that was pressed, the list it was pressed in, and what came of it once it is known. */
type HeldReview = Held<ShadowFeedbackItem> & { readonly mode: 'review' | 'retry'; readonly result: string | null };
const heldReviewKey = (mode: 'review' | 'retry', id: number) => `${mode}-${id}`;

/** The learning reviews as they stand on the page: the list as read, and in the new look what was pressed in its place. */
function reviewsInPlace(mode: 'review' | 'retry', listed: readonly ShadowFeedbackItem[], held: Record<string, HeldReview>, pending: readonly number[]) {
  const mine = Object.fromEntries(Object.values(held).filter((one) => one.mode === mode).map((one) => [String(one.row.feedback_id), one]));
  return inPlace(listed, (item) => String(item.feedback_id), mine, (id) => mine[id].result !== null || pending.includes(Number(id)));
}

function renderFeedbackReviewPanel(props: {
  summary: ShadowFeedbackApiResponse['summary'];
  reviewQueue: ShadowFeedbackItem[];
  retryQueue: ShadowFeedbackItem[];
  queueRead: ReadState;
  loading: boolean;
  error: string;
  pendingFeedbackIds: readonly number[];
  itemErrors: RowErrors;
  held: Record<string, HeldReview>;
  glass: boolean;
  answered: (said: HTMLElement | null) => void;
  reviewRefusal: string;
  onReview: (item: ShadowFeedbackItem, decision: 'approve' | 'reject') => void;
  onRefresh: () => void;
}) {
  const { summary, reviewQueue, retryQueue, queueRead, loading, error, pendingFeedbackIds, itemErrors, held, glass, answered, reviewRefusal, onReview, onRefresh } = props;

  // A list that could not be read shows none of its rows but what is known by itself: a review that was answered.
  const laidReviews = reviewsInPlace('review', queueRead === 'unavailable' ? [] : reviewQueue, held, pendingFeedbackIds);
  const laidRetries = reviewsInPlace('retry', retryQueue, held, pendingFeedbackIds);

  const renderItem = (item: ShadowFeedbackItem, mode: 'review' | 'retry', gone = false) => {
    const busy = pendingFeedbackIds.includes(item.feedback_id);
    const resolvable = isShadowFeedbackResolvable(item);
    const reviewable = resolvable && !reviewRefusal;

    return (
      <article key={`${mode}-${item.feedback_id}`} data-row={glass ? '' : undefined} className={glass ? o.item : 'border border-[color:var(--hide-700)] bg-[var(--hide-900)] p-[var(--s4)]'}>
        <div className={glass ? o.facts : 'flex flex-wrap items-center gap-2 font-mono text-[length:var(--t-xs)] uppercase tracking-[0.12em] text-[color:var(--bone-400)]'}>
          <span>#{item.feedback_id}</span>
          <span>{item.role}</span>
          <span className={`badge ${item.helpful ? 'badge--cleared' : 'badge--restricted'}`}>
            <i>{item.helpful ? '✓' : '▲'}</i>{item.helpful ? 'Helpful' : 'Not helpful'}
          </span>
          {item.outcome_signal && <span>{item.outcome_signal}</span>}
          {item.rating != null && <span>Rating {item.rating}</span>}
          <span className="text-[color:var(--bone-400)]">{formatGymDateTimeShort(item.created_at) ?? item.created_at}</span>
        </div>

        {item.comment ? (
          <p className="t-body mt-[var(--s3)]">{item.comment}</p>
        ) : (
          <p className="t-muted mt-[var(--s3)] italic">No comment provided.</p>
        )}

        {mode === 'retry' && !gone && (
          <p className="mt-[var(--s3)] text-[length:var(--t-xs)] leading-5 text-[color:var(--brass-300)]">
            Review was recorded, but durable learning promotion did not complete. Retry to finish promoting it.
          </p>
        )}

        {!resolvable && (
          <p className="t-muted mt-[var(--s3)]">
            <span aria-hidden>▲</span> Not reviewable: only feedback correlated to a durable SHADOW message can be promoted
            {item.correlation_type ? ` (this item is “${item.correlation_type}”)` : ' (no correlation recorded)'}.
          </p>
        )}

        {gone ? null : (
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy || !reviewable}
            onClick={() => onReview(item, 'approve')}
            className="btn--lever"
          >
            {busy ? 'Working…' : mode === 'retry' ? 'Retry promotion' : 'Approve for learning'}
          </button>
          {mode === 'review' && (
            <button
              type="button"
              disabled={busy || !reviewable}
              onClick={() => onReview(item, 'reject')}
              className="btn--lever"
            >
              Reject
            </button>
          )}
        </div>
        )}
        {gone && held[heldReviewKey(mode, item.feedback_id)]?.result ? (
          <p ref={answered} data-about={String(item.feedback_id)} role="status" className={o.noted}>{held[heldReviewKey(mode, item.feedback_id)].result}</p>
        ) : null}
        {glass ? <RowError about={String(item.feedback_id)} errors={itemErrors} answered={answered} /> : null}
      </article>
    );
  };

  return (
    <section className={glass ? `${o.order} ${o.wide}` : 'mat-leather col-span-full rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s4)]'} data-paper={glass ? '' : undefined}>
      <div className={glass ? o.head : 'mb-3 flex flex-wrap items-center justify-between gap-2'}>
        <div>
          <p className="t-eyebrow">
            SHADOW Learning Review — Human Approval Gate
          </p>
          <p className="t-muted mt-[var(--s2)]">
            Nothing SHADOW learns from user feedback is applied until it is approved here.
          </p>
          {reviewRefusal && (
            <p className="mt-[var(--s2)] text-[length:var(--t-xs)] leading-6 text-[color:var(--brass-300)]">{reviewRefusal}</p>
          )}
        </div>
        <div className="flex items-center gap-3">
          {loading && <span className="t-muted">Loading…</span>}
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="btn--lever"
          >
            Refresh
          </button>
        </div>
      </div>

      {summary && (
        <div className={glass ? o.tally : 'mb-[var(--s4)] flex flex-wrap items-end gap-[var(--s4)]'}>
          {([
            ['Responses (30d)', summary.total_responses],
            ['Helpful', summary.helpful_count],
            ['Avg Rating', summary.avg_rating != null ? summary.avg_rating.toFixed(2) : '—'],
          ] as [string, string | number][]).map(([label, value]) => (
            <div key={label} className="stat flex-1 basis-[144px]">
              <span className="stat-label">{label}</span>
              <span className="stat-val">{value}</span>
            </div>
          ))}
          <RateGauge caption="Satisfaction" percent={summary.satisfaction_rate * 100} />
        </div>
      )}

      {error && (
        <p role="alert" className="alert alert--warning mb-[var(--s4)]"><span className="alert-icon">▲</span><span className="alert-msg">{error}</span></p>
      )}

      {glass ? (
        <UnlistedErrors
          errors={itemErrors}
          listed={[...laidRetries, ...laidReviews].map((one) => one.id)}
        />
      ) : null}

      {laidRetries.length > 0 && (
        <div className="mb-4">
          <p className="t-eyebrow mb-[var(--s3)]">
            Promotion retry required ({retryQueue.length})
          </p>
          <div className="space-y-3">{laidRetries.map((one) => renderItem(one.row, 'retry', one.gone))}</div>
        </div>
      )}

      <p className="t-eyebrow mb-[var(--s3)]">
        {queueRead === 'loaded' ? `Awaiting review (${reviewQueue.length})` : 'Awaiting review'}
      </p>
      {queueRead === 'unavailable' ? (
        // `error` above may be a failed review, with the queue intact; this is
        // the queue itself not having been read.
        <p className="t-muted">
          Feedback awaiting review could not be loaded. The list is unavailable, not empty. Refresh to retry.
        </p>
      ) : reviewQueue.length === 0 ? (
        <p className="t-muted">
          {loading || queueRead === 'loading' ? 'Loading feedback…' : 'No feedback is awaiting human review.'}
        </p>
      ) : null}
      {laidReviews.length > 0 ? (
        <div className={glass ? `space-y-3 ${o.pile}` : 'max-h-[420px] space-y-3 overflow-y-auto pr-1'}>
          {laidReviews.map((one) => renderItem(one.row, 'review', one.gone))}
        </div>
      ) : null}
    </section>
  );
}

export default function AdminShadowConsolePage() {
  const glass = useRoomLook('shadowDesk') === 'new';
  const onFeedback = useAnswerInSight();
  const onCase = useAnswerInSight();
  const onLog = useAnswerInSight();
  const pilotSession = usePilotSession();
  const intakeWriteRefusal = pilotSession.role === 'platform_owner' ? INTAKE_WRITE_REFUSAL : '';
  // The gym-only reads on this console -- authority, the intake queue
  // (review-projection), SHADOW Intelligence (metrics) and Feature Unlocks --
  // refuse the platform owner (OD-2026-10-10-004 ruling 3; OD-2026-10-08-003).
  // For that role their panels are not drawn and their requests are not sent.
  // Null is a session not read yet: nothing gym-only is asked.
  const gymReads: boolean | null = pilotSession.loading ? null : pilotSession.role !== 'platform_owner';
  const [consoleLogs, setConsoleLogs] = useState<ConsoleLogEntry[]>([
    {
      id: newId(),
      timestamp: nowIso(),
      source: 'Admin',
      dataType: 'System',
      status: 'Initialized',
      message: 'SHADOW Admin Console initialized.',
      destination: 'SHADOW Local State',
    },
  ]);
  // The server's refusal of a Promote, by queue item id, shown on that item's
  // row (TSCAP-1, 21A-F1). Cleared when that item's Promote is tried again.
  const [promoteRefusals, setPromoteRefusals] = useState<Record<string, string>>({});
  // Whole sentences for a row: a refused Approve or Reject, or a result that is
  // not known. By case id; cleared when that case's action is tried again.
  const [rowNotices, setRowNotices] = useState<Record<string, { name: string; text: string }>>({});
  // What the old look says only in its log, which it goes to: the new one stays, and says it on the row, beside a notice
  // that is there already and never in its stead. Cleared when that case is pressed again.
  const [rowSays, setRowSays] = useState<Record<string, { name: string; text: string }>>({});
  // New look: the cases whose press is out, and each case that was pressed in its place, with what came of it. The ref is
  // for a key or a command that comes before the next render.
  const casesOutRef = useRef(new Set<string>());
  const [casesOut, setCasesOut] = useState<readonly string[]>([]);
  const [heldCases, setHeldCases] = useState<Record<string, HeldCase>>({});
  // NOTES HOLDS STILL WHILE SOMEBODY WRITES IN IT. A box that is built again somewhere else drops the keyboard in the middle
  // of a word, and the letters after that are the A, R and I keys. So where the panel stands is settled as a read lands,
  // and then only: a panel being written in stays where it is, in its row or in its own place, and so does its row.
  const notesRef = useRef<HTMLTextAreaElement>(null);
  const [panelStays, setPanelStays] = useState(false);
  const [rowStays, setRowStays] = useState(false);
  const laidRef = useRef<readonly { id: string; row: IntakeItem }[]>([]);
  const pickedRef = useRef<IntakeItem | null>(null);
  /** Whether Notes is being written in, and in which case's row (null: in the panel's own place). */
  function writing(): { row: string | null } | null {
    const box = notesRef.current;
    if (!glass || !box || document.activeElement !== box) return null;
    return { row: box.closest<HTMLElement>('[data-row-key]')?.dataset.rowKey ?? null };
  }
  // What the admin typed in the Notes box, by case id. Kept here, not on the
  // queue item, because every read rebuilds the items. The ref is the same
  // value for code that runs after an await.
  const [typedNotes, setTypedNotes] = useState<Record<string, string>>({});
  const typedNotesRef = useRef<Record<string, string>>({});
  // What the upload's reply said about each case, by case id, for the same reason.
  const [uploadAnswers, setUploadAnswers] = useState<Record<string, { classification: string; routed_queue: string; document_type: string }>>({});
  const [commandInput, setCommandInput] = useState('');
  const [pendingQueue, setPendingQueue] = useState<IntakeItem[]>([]);
  const [intakeQueueRead, setIntakeQueueRead] = useState<ReadState>('loading');
  // How many cases the filter matches on the server, and how many to hold on
  // screen (grows with "Show older"). Reads are numbered; the newest wins.
  const [queueTotal, setQueueTotal] = useState<number | null>(null);
  const queueTargetRef = useRef(QUEUE_PAGE);
  const queueReadSeqRef = useRef(0);
  const [olderRead, setOlderRead] = useState<'idle' | 'loading' | 'failed'>('idle');
  // "Show older" refuses a press while its own read or any re-read is out
  // (showOlderFocus.ts); after the last page the focus goes to the first row
  // it added, else to the "Showing" line.
  const olderGuard = useRef<OlderGuard['current']>(null) as OlderGuard;
  const queueRereadsOutRef = useRef(0);
  const [queueRereading, setQueueRereading] = useState(false);
  const queueListRef = useRef<HTMLDivElement>(null);
  const queueShownRef = useRef<HTMLParagraphElement>(null);
  const focusAfterOlder = useFocusAfterOlder();
  // The filter the rows on screen were read under. Until the read for a new
  // filter lands, the page says it is reading, not the old rows' numbers.
  const [queueReadFilter, setQueueReadFilter] = useState<'ALL' | IntakeStatus>('ALL');
  const queueReadFilterRef = useRef<'ALL' | IntakeStatus>('ALL');
  // The header's counts, each the server's total for that status; "—" until
  // their own read has settled.
  const [statusTotals, setStatusTotals] = useState<{ pending: number | null; approved: number | null }>({ pending: null, approved: null });
  const [statusTotalsSettled, setStatusTotalsSettled] = useState(false);
  const [backendQueueReady, setBackendQueueReady] = useState(false);
  // The same fact, readable without waiting for a render. The A / R / I keys
  // reach handleItemAction through a ref that is refreshed in an effect, so
  // for one commit they can still hold the closure in which the state above
  // was true; the refusal in handleItemAction reads this instead.
  const backendQueueReadyRef = useRef(false);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [uploadedFileName, setUploadedFileName] = useState('');
  const [queueFilterStatus, setQueueFilterStatus] = useState<'ALL' | IntakeStatus>('ALL');
  const queueFilterRef = useRef<'ALL' | IntakeStatus>('ALL');
  const [queueSort, setQueueSort] = useState<QueueSort>('newest');
  const [telemetryEvents, setTelemetryEvents] = useState<TelemetryEvent[]>([]);
  const [showTelemetry, setShowTelemetry] = useState(false);
  const [shadowTelemetry, setShadowTelemetry] = useState<ShadowTelemetryApiResponse['telemetry']>([]);
  const [shadowAuthorityChecks, setShadowAuthorityChecks] = useState<ShadowAuthorityApiResponse['authority_checks']>([]);
  const [shadowTelemetryRead, setShadowTelemetryRead] = useState<ReadState>('loading');
  const [shadowAuthorityRead, setShadowAuthorityRead] = useState<ReadState>('loading');
  const [isUploading, setIsUploading] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [uploadError, setUploadError] = useState('');
  // What an upload's answer means when it is not a refusal: in, but the list
  // could not be refreshed; or not known.
  const [uploadNotice, setUploadNotice] = useState('');
  const [lastIngestSummary, setLastIngestSummary] = useState<ShadowUploadResponse | null>(null);
  // Typed against the route's exported OrgMetrics on purpose: this panel
  // once read a flat shape the API had stopped returning, and a blind cast
  // let every tile render NaN/blank for weeks (audit AS-1). Binding to the
  // imported contract makes the next shape change a compile error here.
  const [growthMetrics, setGrowthMetrics] = useState<OrgMetrics | null>(null);
  const [metricsLoading, setMetricsLoading] = useState(false);
  const [metricsError, setMetricsError] = useState('');
  const [feedbackSummary, setFeedbackSummary] = useState<ShadowFeedbackApiResponse['summary']>(null);
  const [feedbackReviewQueue, setFeedbackReviewQueue] = useState<ShadowFeedbackItem[]>([]);
  const [feedbackQueueRead, setFeedbackQueueRead] = useState<ReadState>('loading');
  // Items whose review was recorded but whose learning promotion returned a
  // retryable failure. The GET projection cannot identify these (it does not
  // expose learning-event presence), so they are tracked for this session only.
  const [feedbackRetryQueue, setFeedbackRetryQueue] = useState<ShadowFeedbackItem[]>([]);
  const [feedbackLoading, setFeedbackLoading] = useState(false);
  const [feedbackError, setFeedbackError] = useState('');
  const [feedbackPendingIds, setFeedbackPendingIds] = useState<readonly number[]>([]);
  /** The new look says a refused review on the item that was refused. */
  const [feedbackItemErrors, setFeedbackItemErrors] = useState<RowErrors>({});
  const [heldReviews, setHeldReviews] = useState<Record<string, HeldReview>>({});
  const logsEndRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const handleItemActionRef = useRef(handleItemAction);

  useEffect(() => {
    handleItemActionRef.current = handleItemAction;
  });

  const logAnswered = onLog.answered;
  useEffect(() => {
    if (!glass) {
      logsEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      return;
    }
    // The log goes to its own last line, and the page stays where it is, except for whoever has just sent a command.
    const box = logsEndRef.current?.parentElement;
    if (box) box.scrollTop = box.scrollHeight;
    logAnswered(logsEndRef.current);
  }, [consoleLogs, glass, logAnswered]);

  useEffect(() => {
    if (gymReads === null) return;
    // refreshBackendQueue itself asks only when gymReads is true.
    void refreshBackendQueue().catch((error) => {
      backendQueueReadyRef.current = false;
      setBackendQueueReady(false);
      setPendingQueue([]);
      appendConsoleLog({
        source: 'SHADOW',
        dataType: 'System',
        status: 'Queue Load Failed',
        message: error instanceof Error ? error.message : 'Failed to load backend queue',
        destination: 'SHADOW Local State',
      });
    });

    void refreshShadowOperationalReads().catch(() => {
      // Keep console operational when SHADOW telemetry/authority reads are
      // unavailable. The read marks each stream 'unavailable' itself.
    });

    void refreshShadowFeedbackReviews().catch((error) => {
      setFeedbackReviewQueue([]);
      setFeedbackError(
        error instanceof Error ? error.message : 'Failed to load SHADOW feedback review queue',
      );
    });

    // Load growth metrics asynchronously
    const loadMetrics = async () => {
      setMetricsLoading(true);
      setMetricsError('');
      try {
        const response = await fetch(`${apiBase()}/api/pilot/shadow/metrics?days=30`, {
          credentials: 'include',
        });
        if (!response.ok) {
          setMetricsError(
            response.status === 401 || response.status === 403
              ? 'SHADOW Intelligence is limited to organization admins. The other panels on this page are unaffected.'
              : 'SHADOW Intelligence could not be loaded. The other panels on this page are unaffected.',
          );
          return;
        }
        const payload = (await response.json()) as { metrics?: OrgMetrics } | null;
        if (payload?.metrics?.growth) setGrowthMetrics(payload.metrics);
      } catch {
        setMetricsError('SHADOW Intelligence could not be reached. The other panels on this page are unaffected.');
      } finally {
        setMetricsLoading(false);
      }
    };

    if (gymReads) void loadMetrics();
    // Runs once, when the session has been read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gymReads]);

  const selectedItem = useMemo(() => pendingQueue.find((item) => item.id === selectedItemId) ?? null, [pendingQueue, selectedItemId]);

  // The read state is set here, not in a caller's catch: this runs on mount
  // and again after every review action, promotion and upload.
  async function refreshBackendQueue(): Promise<IntakeItem[]> {
    if (gymReads !== true) return [];
    const seq = ++queueReadSeqRef.current;
    const filter = queueFilterRef.current;
    const status = filter === 'ALL' ? undefined : FILTER_TO_BACKEND[filter];
    const target = Math.max(QUEUE_PAGE, queueTargetRef.current);
    queueRereadsOutRef.current += 1;
    setQueueRereading(true);
    try {
      // The filter goes to the server, so the cut comes after it. The same span
      // as on screen is read again from the top, in reads of at most 200.
      const rows: IntakeItem[] = [];
      let total = 0;
      do {
        const page = await readQueuePage({ limit: Math.min(QUEUE_READ_CAP, target - rows.length), offset: rows.length, ...(status ? { status } : {}) });
        total = page.total;
        const held = rows.length;
        for (const item of page.items) {
          if (!rows.some((row) => row.id === item.id)) rows.push(item);
        }
        // A read that adds no row ends it: a case that moved up between two
        // reads would otherwise bring back only rows already held, for ever.
        if (rows.length === held) break;
      } while (rows.length < Math.min(target, total));

      if (seq === queueReadSeqRef.current) {
        const box = writing();
        setPanelStays(box !== null && box.row === null);
        setRowStays(false);
        // In the panel's own place it is about the picked case, which a new filter may have taken off the list already.
        const written = box === null ? undefined
          : box.row !== null ? laidRef.current.find((one) => one.id === box.row)
          : pickedRef.current ? { id: pickedRef.current.id, row: pickedRef.current } : undefined;
        if (written && !rows.some((row) => row.id === written.id)) {
          const order = [...new Set([...laidRef.current.map((one) => one.id), written.id])];
          setHeldCases((current) => ({ ...current, [written.id]: { ...(current[written.id] ?? { row: written.row, order, result: null }), kept: true } }));
        }
        setPendingQueue(rows);
        setQueueTotal(total);
        setQueueReadFilter(filter);
        queueReadFilterRef.current = filter;
        setOlderRead('idle');
        backendQueueReadyRef.current = true;
        setBackendQueueReady(true);
        setIntakeQueueRead('loaded');
        // A queue read worked, so a message that is only about a failed re-read
        // is no longer true. Refusals and "not known ... the record shows" stay.
        setRowNotices((current) => {
          const kept = Object.fromEntries(Object.entries(current).filter(([, notice]) => !notice.text.includes('could not be read again')));
          return Object.keys(kept).length === Object.keys(current).length ? current : kept;
        });
      }
      void refreshStatusTotals(seq);
      return rows;
    } catch (error) {
      if (seq === queueReadSeqRef.current) {
        setRowStays(Boolean(writing()?.row));
        setIntakeQueueRead('unavailable');
        // The list is no longer on screen, so the review and promotion writes
        // are refused until a read comes back: the A / R / I keys would
        // otherwise act on a selected row the admin cannot see.
        backendQueueReadyRef.current = false;
        setBackendQueueReady(false);
        setStatusTotals({ pending: null, approved: null });
        setStatusTotalsSettled(true);
      }
      throw error;
    } finally {
      queueRereadsOutRef.current -= 1;
      if (queueRereadsOutRef.current === 0) setQueueRereading(false);
    }
  }

  // The header's Pending and Approved: the server's total for each status
  // (limit 1), so they are right past the rows on screen and under any filter.
  async function refreshStatusTotals(seq: number) {
    const [pending, approved] = await Promise.allSettled([
      readQueuePage({ limit: 1, status: 'pending_review' }),
      readQueuePage({ limit: 1, status: 'approved' }),
    ]);
    if (seq !== queueReadSeqRef.current) return;
    setStatusTotals({
      pending: pending.status === 'fulfilled' ? pending.value.total : null,
      approved: approved.status === 'fulfilled' ? approved.value.total : null,
    });
    setStatusTotalsSettled(true);
  }

  // "Show older": the next 25 after the rows on screen, under the same filter.
  // It does nothing while a re-read is out, and a re-read that starts while it
  // is out takes its place: the page is then dropped, never added to rows it
  // was not read after. When it lands it adds to the rows on screen now.
  async function loadOlderCases() {
    if (gymReads !== true || queueRereadsOutRef.current > 0) return;
    const filter = queueFilterRef.current;
    const read = beginOlderRead(olderGuard, filter);
    if (!read) return;
    const seq = queueReadSeqRef.current;
    const status = filter === 'ALL' ? undefined : FILTER_TO_BACKEND[filter];
    setOlderRead('loading');
    let landed = false;
    try {
      const page = await readQueuePage({ limit: QUEUE_PAGE, offset: pendingQueue.length, ...(status ? { status } : {}) });
      if (seq !== queueReadSeqRef.current || olderGuard.current !== read) return;
      landed = true;
      const added = page.items.filter((item) => !pendingQueue.some((row) => row.id === item.id));
      const shown = pendingQueue.length + added.length;
      setPendingQueue((current) => [...current, ...page.items.filter((item) => !current.some((row) => row.id === item.id))]);
      queueTargetRef.current = Math.max(queueTargetRef.current, shown);
      setQueueTotal(page.total);
      setOlderRead('idle');
      if (shown >= page.total) {
        focusAfterOlder(() => findAddedRow(queueListRef.current, added[0]?.id ?? null) ?? queueShownRef.current);
      }
    } catch {
      if (seq === queueReadSeqRef.current && olderGuard.current === read) {
        landed = true;
        setOlderRead('failed');
      }
    } finally {
      endOlderRead(olderGuard, read);
      // Dropped for a newer read: that read speaks for the list.
      if (!landed) setOlderRead((current) => (current === 'loading' ? 'idle' : current));
    }
  }

  function changeQueueFilter(next: 'ALL' | IntakeStatus) {
    queueFilterRef.current = next;
    queueTargetRef.current = QUEUE_PAGE;
    setHeldCases({});
    setPanelStays(false);
    setRowStays(false);
    setQueueFilterStatus(next);
    void refreshBackendQueue().catch(() => {
      // The read marks the queue unavailable itself.
    });
  }

  async function refreshShadowFeedbackReviews() {
    setFeedbackLoading(true);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/shadow/feedback?limit=200`, {
        credentials: 'include',
      });
      const payload = (await response.json().catch(() => null)) as
        | (Partial<ShadowFeedbackApiResponse> & { error?: string })
        | null;

      if (!response.ok || payload?.ok !== true || !Array.isArray(payload.items)) {
        throw new Error(payload?.error || 'Failed to load SHADOW feedback review queue');
      }

      setFeedbackSummary(payload.summary ?? null);
      setFeedbackReviewQueue(selectShadowFeedbackReviewQueue(payload.items));
      setFeedbackQueueRead('loaded');
      setFeedbackError('');
    } catch (error) {
      setFeedbackQueueRead('unavailable');
      throw error;
    } finally {
      setFeedbackLoading(false);
    }
  }

  async function handleFeedbackReview(item: ShadowFeedbackItem, decision: 'approve' | 'reject') {
    onFeedback.pressed(String(item.feedback_id));
    const mode = feedbackRetryQueue.some((entry) => entry.feedback_id === item.feedback_id) ? 'retry' : 'review';
    if (glass) {
      const order = reviewsInPlace(mode, mode === 'retry' ? feedbackRetryQueue : feedbackReviewQueue, heldReviews, feedbackPendingIds).map((one) => one.id);
      setHeldReviews((current) => ({ ...current, [heldReviewKey(mode, item.feedback_id)]: { row: item, order, mode, result: null } }));
    }
    const cameOf = (result: string) => setHeldReviews((current) => Object.fromEntries(
      Object.entries(current).map(([key, one]) => [key, one.row.feedback_id === item.feedback_id ? { ...one, result } : one]),
    ));
    setFeedbackPendingIds((current) => [...current, item.feedback_id]);
    setFeedbackError('');
    setFeedbackItemErrors((current) => without(current, String(item.feedback_id)));
    // Once the server has taken the review, whatever fails after it is the list's failure and not the review's.
    let taken = false;

    try {
      const response = await fetch(`${apiBase()}/api/pilot/shadow/feedback`, {
        credentials: 'include',
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ feedbackId: item.feedback_id, decision }),
      });
      const payload = (await response.json().catch(() => null)) as ShadowFeedbackReviewApiResponse | null;
      const outcome = interpretShadowFeedbackReviewResponse({
        status: response.status,
        payload,
        feedbackId: item.feedback_id,
        decision,
      });

      // The review landed but downstream learning promotion did not. Keep the
      // item actionable instead of letting the failure disappear.
      if (outcome.kind === 'retry_required') {
        taken = true;
        setFeedbackRetryQueue((prev) => (
          prev.some((entry) => entry.feedback_id === item.feedback_id) ? prev : [item, ...prev]
        ));
        setFeedbackError(outcome.message);
        cameOf(outcome.message);
        appendConsoleLog({
          source: 'SHADOW',
          dataType: 'System',
          status: 'Learning Promotion Retry Required',
          message: outcome.message,
          destination: 'SHADOW Local State',
        });
        await refreshShadowFeedbackReviews();
        return;
      }

      if (outcome.kind !== 'resolved') {
        throw new Error(outcome.message);
      }

      taken = true;
      setFeedbackRetryQueue((prev) => prev.filter((entry) => entry.feedback_id !== item.feedback_id));
      const result = outcome.alreadyResolved
        ? `Feedback #${item.feedback_id} was already resolved; decision re-confirmed as ${outcome.decision}.`
        : `Feedback #${item.feedback_id} ${outcome.decision === 'approve' ? 'approved for learning' : 'rejected'}.`;
      cameOf(result);
      appendConsoleLog({
        source: 'Admin',
        dataType: 'System',
        status: outcome.decision === 'approve' ? 'Feedback Approved' : 'Feedback Rejected',
        message: result,
        destination: 'SHADOW Local State',
      });
      appendTelemetry('feedback reviewed', { feedbackId: item.feedback_id, decision: outcome.decision });
      await refreshShadowFeedbackReviews();
    } catch (error) {
      const message = error instanceof Error ? error.message : `Failed to ${decision} feedback`;
      if (glass && taken) {
        setFeedbackError(message);
        return;
      }
      setFeedbackItemErrors((current) => ({ ...current, [item.feedback_id]: { name: `#${item.feedback_id}`, text: message } }));
      if (!glass) setFeedbackError(message);
      appendConsoleLog({
        source: 'SHADOW',
        dataType: 'System',
        status: 'Feedback Review Failed',
        message,
        destination: 'SHADOW Local State',
      });
    } finally {
      setFeedbackPendingIds((current) => current.filter((one) => one !== item.feedback_id));
    }
  }

  async function refreshShadowOperationalReads() {
    let telemetryResponse: Response;
    let authorityResponse: Response | null;
    try {
      [telemetryResponse, authorityResponse] = await readShadowOperationalStreams(gymReads === true);
    } catch (error) {
      setShadowTelemetryRead('unavailable');
      setShadowAuthorityRead('unavailable');
      throw error;
    }

    // A refused read, a body that will not parse, an application ok that is
    // not true, or a missing list leaves that stream 'unavailable'. It used to
    // leave the array empty and say nothing, so the panel read "No SHADOW
    // telemetry events returned."
    const telemetryPayload = telemetryResponse.ok
      ? ((await telemetryResponse.json().catch(() => null)) as Partial<ShadowTelemetryApiResponse> | null)
      : null;
    if (telemetryPayload?.ok === true && Array.isArray(telemetryPayload.telemetry)) {
      setShadowTelemetry(telemetryPayload.telemetry);
      setShadowTelemetryRead('loaded');
    } else {
      setShadowTelemetryRead('unavailable');
    }

    if (authorityResponse === null) return;
    const authorityPayload = authorityResponse.ok
      ? ((await authorityResponse.json().catch(() => null)) as Partial<ShadowAuthorityApiResponse> | null)
      : null;
    if (authorityPayload?.ok === true && Array.isArray(authorityPayload.authority_checks)) {
      setShadowAuthorityChecks(authorityPayload.authority_checks);
      setShadowAuthorityRead('loaded');
    } else {
      setShadowAuthorityRead('unavailable');
    }
  }

  function appendTelemetry(event: TelemetryEvent['event'], payload: Record<string, unknown>) {
    setTelemetryEvents((prev) => [{ timestamp: nowIso(), event, payload }, ...prev].slice(0, 200));
  }

  function appendConsoleLog(entry: Omit<ConsoleLogEntry, 'id' | 'timestamp'>) {
    setConsoleLogs((prev) => [
      ...prev,
      {
        id: newId(),
        timestamp: nowIso(),
        ...entry,
      },
    ]);
  }

  // Only a 4xx is a refusal. A 5xx or a dropped connection leaves the result
  // not known. An OK reply is the server's answer; if the queue then cannot be
  // read again that is a separate, named failure.
  async function sendReviewAction(
    body: Record<string, unknown>,
    refusal: new (message: string) => Error,
    fallback: string,
    onAccepted: (answer: { athlete_id?: string }) => void,
  ) {
    let response: Response;
    try {
      response = await fetch(`${apiBase()}/api/pilot/intake/review-action`, {
        credentials: 'include',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch {
      throw new ResultUnknown();
    }
    const payload = (await response.json().catch(() => ({}))) as { error?: string; athlete_id?: string };
    if (!response.ok) {
      if (response.status === 409) {
        // The case moved since this screen read it: show what it is now.
        try {
          await refreshBackendQueue();
        } catch {
          // The read marks the queue unavailable itself.
        }
      }
      if (response.status < 500) throw new refusal(payload.error || fallback);
      throw new ResultUnknown();
    }
    // The server answered OK: the notes were used, whatever the re-read does.
    onAccepted(payload);
    try {
      await refreshBackendQueue();
    } catch {
      throw new ReadbackFailed();
    }
    // The telemetry and authority streams are other panels' reads. They set
    // their own unavailable state; their failure says nothing about the queue.
    try {
      await refreshShadowOperationalReads();
    } catch {
      // not the queue's failure
    }
    return payload;
  }

  // After a result that is not known: read the queue again and say what the
  // record shows, never "saved" or "not saved".
  async function describeUnknown(item: IntakeItem, action: RowAction): Promise<string> {
    if (gymReads !== true) {
      return 'It is not known whether this went through, and the queue could not be read again to check.';
    }
    try {
      // That one case, whatever the filter: a case that only left the filter
      // is still on the record.
      const one = await readQueuePage({ intake_case_id: item.intakeCaseId, limit: 1 });
      const now = one.items.find((entry) => entry.intakeCaseId === item.intakeCaseId);
      void refreshBackendQueue().catch(() => {
        // The read marks the queue unavailable itself.
      });
      return `It is not known whether this went through. ${recordSays(action, now ? now.status : null)}`;
    } catch {
      // The list on screen is as old as before the action: read it again, so
      // a failure there takes it off the screen and says so.
      let rows: IntakeItem[];
      try {
        rows = await refreshBackendQueue();
      } catch {
        // The read marks the queue unavailable itself.
        return 'It is not known whether this went through, and the queue could not be read again to check.';
      }
      // The rows this read returned: the list in state is still the old one here.
      const now = rows.find((entry) => entry.intakeCaseId === item.intakeCaseId);
      return now
        ? `It is not known whether this went through. ${recordSays(action, now.status)}`
        : 'It is not known whether this went through. The queue was read again, and this case is not in the part read.';
    }
  }

  async function processReviewAction(item: IntakeItem, backendAction: 'approve' | 'reject') {
    if (!backendQueueReady) {
      throw new Error('Review action blocked: backend review queue is unavailable.');
    }
    const sentNotes = typedNotesRef.current[item.intakeCaseId] ?? '';
    holdCase(item);
    await sendReviewAction(
      { intake_case_id: item.intakeCaseId, action: backendAction, notes: sentNotes, expected_status: item.caseStatus },
      ReviewRefusal,
      `Failed to ${backendAction} intake case`,
      // Used: a Reject is final. An Approve keeps the notes, because Promote reads them next.
      () => {
        if (backendAction === 'reject') clearNotesIfUnchanged(item.intakeCaseId, sentNotes);
        cameOfCase(item, backendAction === 'approve' ? 'Approved' : 'Rejected', reviewRecorded(item, backendAction));
      },
    );
  }

  async function processPromotion(item: IntakeItem) {
    if (!backendQueueReady) {
      throw new Error('Promotion blocked: backend review queue is unavailable.');
    }

    const sentNotes = typedNotesRef.current[item.intakeCaseId] ?? '';
    const promotionPayload = parsePromotionPayloadFromNotes(sentNotes);
    if (!promotionPayload) {
      appendConsoleLog({
        source: 'SHADOW',
        dataType: item.dataType,
        status: 'Promotion Blocked',
        message: NOTES_NEEDED,
        destination: item.suggestedDestination,
      });
      sayOnRow(item, NOTES_NEEDED);
      return null;
    }

    holdCase(item);
    const promotePayload = await sendReviewAction(
      {
        intake_case_id: item.intakeCaseId,
        action: 'promote',
        notes: 'Promoted from SHADOW Admin Console',
        promotion: promotionPayload,
      },
      PromoteRefusal,
      'Promotion failed',
      // Used: the notes were the promotion payload and it is now in the records.
      (answer) => {
        clearNotesIfUnchanged(item.intakeCaseId, sentNotes);
        cameOfCase(item, 'Imported', promoted(item, answer.athlete_id));
      },
    );
    return promotePayload;
  }

  const reviewRecorded = (item: IntakeItem, action: 'approve' | 'reject') =>
    `Backend ${action === 'approve' ? 'approval' : 'rejection'} recorded for intake case ${item.intakeCaseId}.`;
  const promoted = (item: IntakeItem, athleteId: string | undefined) =>
    `Case ${item.intakeCaseId} promoted to domain records${athleteId ? ` for athlete ${athleteId}` : ''}.`;

  /** The case keeps the place it is pressed in, whatever filter or order it no longer fits, until those are chosen again. */
  function holdCase(item: IntakeItem) {
    if (glass) setHeldCases((current) => ({ ...current, [item.id]: { row: item, order: current[item.id]?.order ?? laidQueue.map((one) => one.id), result: null } }));
  }
  /** Done to it by its last press here, and still so. */
  const isDone = (item: IntakeItem, action: keyof typeof DONE) =>
    heldCases[item.id]?.result?.status === DONE[action] && item.status === DONE[action];
  function cameOfCase(item: IntakeItem, status: IntakeStatus, text: string) {
    setHeldCases((current) => (current[item.id] ? { ...current, [item.id]: { ...current[item.id], result: { status, text } } } : current));
  }

  function sayOnRow(item: IntakeItem, text: string) {
    if (glass) setRowSays((current) => ({ ...current, [item.id]: { name: item.itemName, text } }));
  }

  function handleViewAction(item: IntakeItem, itemId: string) {
    setSelectedItemId(itemId);
    setPanelStays(false);
    appendConsoleLog({
      source: 'Admin',
      dataType: item.dataType,
      status: 'Viewed',
      message: `Viewing intake item ${item.itemName}.`,
      destination: item.suggestedDestination,
    });
  }

  async function handleReviewAction(item: IntakeItem, action: 'APPROVE' | 'REJECT') {
    const isApprove = action === 'APPROVE';
    const backendAction = isApprove ? 'approve' : 'reject';
    setRowNotices((current) => {
      const next = { ...current };
      delete next[item.id];
      return next;
    });
    try {
      await processReviewAction(item, backendAction);
    } catch (error) {
      // Shown on the row, as a Promote refusal is. Only a 4xx is the server's
      // "no"; the rest say what is and is not known.
      let notice: string;
      if (error instanceof ReviewRefusal) {
        notice = `${isApprove ? 'Approve' : 'Reject'} refused: ${error.message}`;
      } else if (error instanceof ResultUnknown) {
        notice = await describeUnknown(item, backendAction);
      } else if (error instanceof ReadbackFailed) {
        notice = 'The server accepted this, but the queue could not be read again to show it. Reload the queue to see the record.';
      } else {
        notice = error instanceof Error ? error.message : 'That did not go through.';
      }
      setRowNotices((current) => ({ ...current, [item.id]: { name: item.itemName, text: notice } }));
      appendConsoleLog({
        source: 'SHADOW',
        dataType: item.dataType,
        status: 'Blocked',
        message: notice,
        destination: item.suggestedDestination,
      });
      return;
    }
    appendTelemetry(isApprove ? 'item approved' : 'item rejected', { itemId: item.id, itemName: item.itemName });
    appendConsoleLog({
      source: 'Admin',
      dataType: item.dataType,
      status: isApprove ? 'Approved' : 'Rejected',
      message: reviewRecorded(item, backendAction),
      destination: item.suggestedDestination,
    });
  }

  async function handleImportAction(item: IntakeItem) {
    if (item.status !== 'Approved') {
      appendConsoleLog({
        source: 'SHADOW',
        dataType: item.dataType,
        status: 'Blocked',
        message: `Import blocked for ${item.itemName}. Item requires Jason/Admin approval first.`,
        destination: item.suggestedDestination,
      });
      sayOnRow(item, `Import blocked for ${item.itemName}. Item requires Jason/Admin approval first.`);
      return;
    }

    setPromoteRefusals((current) => {
      const next = { ...current };
      delete next[item.id];
      return next;
    });
    setRowNotices((current) => {
      const next = { ...current };
      delete next[item.id];
      return next;
    });
    let promotePayload: Awaited<ReturnType<typeof processPromotion>>;
    try {
      promotePayload = await processPromotion(item);
    } catch (error) {
      // Only the server's own refusal goes on the row. A lost connection or a
      // failed re-read after the server accepted is not a refusal: it gets a
      // generic console line and no browser error text.
      const refused = error instanceof PromoteRefusal;
      let unknownNotice = '';
      if (refused) {
        setPromoteRefusals((current) => ({ ...current, [item.id]: error.message }));
      } else if (error instanceof ResultUnknown) {
        unknownNotice = await describeUnknown(item, 'promote');
        setRowNotices((current) => ({ ...current, [item.id]: { name: item.itemName, text: unknownNotice } }));
      } else if (error instanceof ReadbackFailed) {
        unknownNotice = 'The server accepted this, but the queue could not be read again to show it. Reload the queue to see the record.';
        setRowNotices((current) => ({ ...current, [item.id]: { name: item.itemName, text: unknownNotice } }));
      }
      appendConsoleLog({
        source: 'SHADOW',
        dataType: item.dataType,
        status: 'Promotion Blocked',
        message: refused
          ? error.message
          : unknownNotice || 'Promotion could not be confirmed. Reload the queue to see whether it went through.',
        destination: item.suggestedDestination,
      });
      return;
    }
    if (!promotePayload) {
      return;
    }

    appendTelemetry('item imported', { itemId: item.id, itemName: item.itemName, destination: item.suggestedDestination });
    appendConsoleLog({
      source: 'SHADOW',
      dataType: item.dataType,
      status: 'Imported',
      message: promoted(item, promotePayload.athlete_id),
      destination: item.suggestedDestination,
    });
  }

  async function handleItemAction(itemId: string, action: 'VIEW' | 'APPROVE' | 'REJECT' | 'IMPORT', byCommand = false) {
    const item = pendingQueue.find((entry) => entry.id === itemId);
    if (!item) {
      return;
    }
    // A typed command is answered in the log over its box, where whoever typed it is looking.
    if (!byCommand) onCase.pressed(itemId);

    if (action === 'VIEW') {
      handleViewAction(item, itemId);
      return;
    }

    // Also covers the command bar and the A/R/I shortcuts, which reach the same
    // refused routes as the buttons.
    if (intakeWriteRefusal) {
      appendConsoleLog({
        source: 'SHADOW',
        dataType: item.dataType,
        status: 'Blocked',
        message: intakeWriteRefusal,
        destination: 'SHADOW Local State',
      });
      return;
    }

    // With no row on screen, only a key or a typed command gets here, and the log is where it is answered.
    if (!backendQueueReadyRef.current || queueFilterRef.current !== queueReadFilterRef.current) onLog.pressed('log');

    // The queue's last read failed, so the queue list is no longer on screen. Refuse
    // here, where the keys and the typed commands arrive, and say so: the
    // guards inside processReviewAction / processPromotion stay as the second
    // line. processPromotion's throw is caught in handleImportAction and shown on
    // the row; Approve and Reject still show nothing on a throw.
    if (!backendQueueReadyRef.current) {
      appendConsoleLog({
        source: 'SHADOW',
        dataType: item.dataType,
        status: 'Blocked',
        message:
          action === 'IMPORT'
            ? 'Promotion blocked: backend review queue is unavailable.'
            : 'Review action blocked: backend review queue is unavailable.',
        destination: 'SHADOW Local State',
      });
      return;
    }

    // A new filter's read is out, so the rows are not on screen: a key press
    // must not act on a case from the old filter that cannot be seen.
    if (queueFilterRef.current !== queueReadFilterRef.current) {
      appendConsoleLog({
        source: 'SHADOW',
        dataType: item.dataType,
        status: 'Blocked',
        message: 'Blocked: the list for this filter is still being read. Nothing was sent.',
        destination: 'SHADOW Local State',
      });
      return;
    }

    const act = async () => {
      if (action === 'APPROVE' || action === 'REJECT') await handleReviewAction(item, action);
      else await handleImportAction(item);
    };
    if (!glass) {
      await act();
      return;
    }
    // One press at a time for a case, however it is pressed, and what was done to it is not done again by a second press in
    // the same place. Its buttons say so. A typed command is never a second press.
    if (casesOutRef.current.has(itemId) || (!byCommand && isDone(item, action))) return;
    casesOutRef.current.add(itemId);
    setCasesOut([...casesOutRef.current]);
    setRowSays((current) => without(current, itemId));
    try {
      await act();
    } finally {
      casesOutRef.current.delete(itemId);
      setCasesOut([...casesOutRef.current]);
    }
  }

  // What the console says about the queue when it has no read to speak from;
  // null once a read has come back. The typed commands answer from this before
  // they count the queue, the same as the panel does.
  const intakeQueueNotRead =
    intakeQueueRead === 'unavailable'
      ? INTAKE_QUEUE_UNAVAILABLE
      : intakeQueueRead === 'loading'
        ? INTAKE_QUEUE_LOADING
        : null;

  function handleCommandSubmit(e: React.SyntheticEvent<HTMLFormElement>) {
    e.preventDefault();
    const submitted = commandInput.trim().toLowerCase();
    if (!submitted) {
      return;
    }
    onLog.pressed('log');

    appendTelemetry('command submitted', { command: submitted });
    appendConsoleLog({
      source: 'Admin',
      dataType: 'Command',
      status: 'Submitted',
      message: `Command received: ${submitted}`,
      destination: 'SHADOW Local State',
    });

    if (submitted === 'status') {
      appendConsoleLog({
        source: 'SHADOW',
        dataType: 'System',
        status: 'Status',
        message: `Queue=${intakeQueueRead === 'loaded' ? `${pendingQueue.length} shown of ${queueTotal ?? pendingQueue.length}` : intakeQueueRead} | Selected=${selectedItem ? selectedItem.itemName : 'None'}`,
        destination: 'SHADOW Local State',
      });
    } else if (submitted === 'list') {
      appendConsoleLog({
        source: 'SHADOW',
        dataType: 'System',
        status: 'List',
        message:
          intakeQueueNotRead
            ?? (pendingQueue.length === 0
              ? 'No pending intake items in queue.'
              : `Cases shown (${pendingQueue.length} of ${queueTotal ?? pendingQueue.length}): ${pendingQueue.map((item) => item.itemName).join(' | ')}`),
        destination: 'SHADOW Local State',
      });
    } else if (submitted === 'clear') {
      setConsoleLogs([
        {
          id: newId(),
          timestamp: nowIso(),
          source: 'SHADOW',
          dataType: 'System',
          status: 'Cleared',
          message: 'Console log cleared by admin command.',
          destination: 'SHADOW Local State',
        },
      ]);
    } else if (submitted === 'summarize' || submitted === 'merge') {
      appendConsoleLog({
        source: 'SHADOW',
        dataType: 'System',
        status: 'Summary',
        message:
          intakeQueueNotRead
            ?? `Queue status: ${pendingQueue.length} of ${queueTotal ?? pendingQueue.length} case(s) shown. Review documents, then ${INTAKE_IMPORT_OFFERED ? 'APPROVE and IMPORT' : 'APPROVE or REJECT'}.`,
        destination: 'Admin Hub',
      });
    } else if (submitted === 'approve' || submitted === 'reject') {
      if (!selectedItem) {
        appendConsoleLog({
          source: 'SHADOW',
          dataType: 'Command',
          status: 'No Target',
          message: `Command ${submitted} requires a selected queue item (use VIEW).`,
          destination: 'SHADOW Local State',
        });
      } else {
        const action = submitted.toUpperCase() as 'APPROVE' | 'REJECT';
        void handleItemAction(selectedItem.id, action, true);
      }
    } else {
      appendConsoleLog({
        source: 'SHADOW',
        dataType: 'Command',
        status: 'Placeholder',
        message: `Unknown command: ${submitted}. Use merge | status | list | clear | summarize | approve | reject`,
        destination: 'SHADOW Local State',
      });
    }

    setCommandInput('');
  }

  function handleUploadButtonClick() {
    appendTelemetry('file upload clicked', { ui: 'external-sources' });
    fileInputRef.current?.click();
  }

  async function processUploadedPdf(file: File) {
    onCase.pressed('upload');
    setUploadError('');

    if (!file.name.toLowerCase().endsWith('.pdf')) {
      setUploadError('Only PDF files are accepted.');
      appendConsoleLog({
        source: 'SHADOW',
        dataType: 'File Intake',
        status: 'Validation Failed',
        message: `Rejected upload ${file.name}. Only PDF files are supported.`,
        destination: 'SHADOW Local State',
      });
      return;
    }

    setIsUploading(true);
    setUploadedFileName(file.name);
    setUploadNotice('');

    const formData = new FormData();
    formData.append('file', file);
    formData.append('hint', 'admin-upload');
    formData.append('document_type', 'general_intake');

    // The upload and the refresh after it are separate steps: once the upload
    // has answered 2xx the file is in, whatever the list read does.
    let response: Response | null = null;
    let payload: (ShadowUploadResponse | { error?: string }) | null = null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPLOAD_DEADLINE_MS);
    try {
      response = await fetch(`${apiBase()}/api/pilot/shadow/upload`, {
        credentials: 'include',
        method: 'POST',
        body: formData,
        signal: controller.signal,
      });
      payload = (await response.json().catch(() => null)) as ShadowUploadResponse | { error?: string } | null;
    } catch {
      response = null;
    } finally {
      clearTimeout(timer);
    }

    try {
      if (!response || response.status >= 500) {
        // A dropped connection, the deadline or a 5xx: not known. Read the
        // queue before offering the upload again.
        const words = await describeLostUpload(file.name);
        setUploadNotice(words);
        appendConsoleLog({
          source: 'SHADOW',
          dataType: 'File Intake',
          status: 'Not Known',
          message: words,
          destination: 'SHADOW Local State',
        });
        return;
      }

      if (!response.ok) {
        const message = payload && 'error' in payload && payload.error ? payload.error : 'Ingest request failed';
        setUploadError(message);
        appendConsoleLog({
          source: 'SHADOW',
          dataType: 'File Intake',
          status: 'Error',
          message: `Upload refused: ${message}`,
          destination: 'SHADOW Local State',
        });
        return;
      }

      const destination = toDestination('Admin Hub');
      const answered = payload && 'ok' in payload && typeof payload.intake_case_id === 'string' ? payload : null;
      if (answered) {
        const now = nowIso();
        const newItem: IntakeItem = {
          id: answered.intake_case_id,
          intakeCaseId: answered.intake_case_id,
          itemName: file.name,
          dataType: 'File Intake',
          source: 'Admin Upload',
          suggestedDestination: destination,
          status: 'Pending',
          caseStatus: 'pending_review',
          reviewNeeded: true,
          caseFacts: '',
          timestamp: now,
          lastUpdatedAt: now,
        };

        setUploadAnswers((prev) => ({
          ...prev,
          [answered.intake_case_id]: {
            classification: answered.classification,
            routed_queue: answered.routed_queue,
            document_type: answered.document_type,
          },
        }));
        setPendingQueue((prev) => [newItem, ...prev.filter((entry) => entry.intakeCaseId !== newItem.intakeCaseId)]);
        // Not from under somebody's pen: the words would go on in another case's Notes.
        if (writing() === null) setSelectedItemId(newItem.id);
        setLastIngestSummary(answered);
      } else {
        setUploadNotice(`${file.name} is in. Its case number could not be read from the answer.`);
      }

      const caseWords = answered ? `${file.name} is in as case ${answered.intake_case_id}.` : `${file.name} is in.`;
      try {
        await refreshBackendQueue();
      } catch {
        setUploadNotice(`${caseWords} The list could not be refreshed. Do not upload it again; reload the queue to see it.`);
        appendConsoleLog({
          source: 'SHADOW',
          dataType: 'File Intake',
          status: 'Uploaded; list refresh failed',
          message: `${caseWords} The list could not be refreshed.`,
          destination,
        });
        return;
      }
      try {
        await refreshShadowOperationalReads();
      } catch {
        // Other panels' reads; they mark their own state.
      }

      appendConsoleLog({
        source: 'SHADOW',
        dataType: 'File Intake',
        status: 'Processed',
        message: answered ? `PDF processed and staged as case ${answered.intake_case_id}.` : `${caseWords}`,
        destination,
      });
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  }

  // After an upload whose answer was lost: read the newest cases, with no
  // filter, and say whether one with this file name is there and when it was
  // added. Its time is not compared with the press: one is the server's clock
  // and the other this device's, and an older upload of the same name may be
  // there too, so the person decides.
  async function describeLostUpload(fileName: string): Promise<string> {
    try {
      const newest = await readQueuePage({ limit: QUEUE_PAGE });
      // The server stores the cleaned name ("waiver (1).pdf" is "waiver _1_.pdf").
      const storedName = safeShadowUploadName(fileName);
      const match = newest.items.find((item) => item.itemName === `SHADOW upload: ${storedName}`);
      void refreshBackendQueue().catch(() => {
        // The read marks the queue unavailable itself.
      });
      if (match) {
        return `It is not known whether ${fileName} went in. The queue shows ${storedName}, added ${formatGymDateTime(match.timestamp) ?? match.timestamp}, as case ${match.intakeCaseId}. If that is this upload, do not send it again.`;
      }
      return `It is not known whether ${fileName} went in. The queue does not show ${storedName} yet; it may still be on its way in.`;
    } catch {
      return `It is not known whether ${fileName} went in, and the queue could not be read to check. Reload the queue before uploading it again.`;
    }
  }

  function handleFileUploadChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) {
      return;
    }
    void processUploadedPdf(file);
  }

  function handleFileDrop(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDragOver(false);
    const file = event.dataTransfer.files?.[0];
    if (!file) {
      return;
    }
    void processUploadedPdf(file);
  }

  /** Typed notes for a case. Emptying the box clears them. */
  function setNotesFor(caseId: string, value: string) {
    const next = { ...typedNotesRef.current };
    if (value === '') delete next[caseId];
    else next[caseId] = value;
    typedNotesRef.current = next;
    setTypedNotes(next);
  }

  /** Clears the typed notes only if they are still what was sent: more typed while the request ran stays. */
  function clearNotesIfUnchanged(caseId: string, sent: string) {
    if ((typedNotesRef.current[caseId] ?? '') === sent) setNotesFor(caseId, '');
  }

  useEffect(() => {
    // New look: letters typed in a box are never a shortcut, not even once the box has gone from under the keyboard. Only
    // somebody who moves from it themselves, by hand or with Tab, is done writing.
    const isBox = (on: EventTarget | null) => on instanceof HTMLTextAreaElement || on instanceof HTMLInputElement;
    let wasWriting = isBox(document.activeElement);
    const enters = (event: FocusEvent) => { if (isBox(event.target)) wasWriting = true; };
    const moves = (event: Event) => {
      if (event instanceof KeyboardEvent && event.key !== 'Tab') return;
      wasWriting = isBox(event.type === 'pointerdown' ? event.target : document.activeElement);
    };
    function onGlobalKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      const tagName = target?.tagName;
      const isTypingElement = tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT';
      if (isTypingElement) {
        wasWriting = true;
        return;
      }
      if (glass && wasWriting) {
        return;
      }

      const key = event.key.toLowerCase();
      const runAction = (action: 'APPROVE' | 'REJECT' | 'IMPORT') => {
        if (!selectedItemId) {
          return;
        }
        void handleItemActionRef.current(selectedItemId, action);
      };

      if (key === 'a') {
        event.preventDefault();
        runAction('APPROVE');
      } else if (key === 'r') {
        event.preventDefault();
        runAction('REJECT');
      } else if (key === 'i' && INTAKE_IMPORT_OFFERED) {
        event.preventDefault();
        runAction('IMPORT');
      } else if (key === 'v' && selectedItemId) {
        event.preventDefault();
        void handleItemActionRef.current(selectedItemId, 'VIEW');
      }
    }

    window.addEventListener('keydown', onGlobalKeyDown);
    document.addEventListener('focusin', enters, true);
    const ways = ['pointerdown', 'click', 'keyup'] as const;
    ways.forEach((way) => document.addEventListener(way, moves, true));
    return () => {
      window.removeEventListener('keydown', onGlobalKeyDown);
      document.removeEventListener('focusin', enters, true);
      ways.forEach((way) => document.removeEventListener(way, moves, true));
    };
  }, [selectedItemId, glass]);

  const filteredSortedQueue = useMemo(() => {
    const filtered = pendingQueue.filter((item) => queueFilterStatus === 'ALL' || item.status === queueFilterStatus);

    return [...filtered].sort((a, b) => {
      if (queueSort === 'oldest') {
        return new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime();
      }
      if (queueSort === 'status') {
        return a.status.localeCompare(b.status) || new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime();
      }
      return new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime();
    });
  }, [pendingQueue, queueFilterStatus, queueSort]);

  const laidQueue = inPlace(filteredSortedQueue, (item) => item.id, heldCases, (id) =>
    heldCases[id].result !== null || heldCases[id].kept === true || casesOut.includes(id) || id in rowNotices || id in promoteRefusals || id in rowSays);

  useKeyboardOnRow(queueListRef, laidQueue.filter((one) => one.gone).map((one) => one.id));
  useEffect(() => { laidRef.current = laidQueue; pickedRef.current = selectedItem ?? pickedRef.current; });
  // A list that could not be read goes from the page, and on a phone what is being written would go up under the bar with it.
  useEffect(() => {
    if (intakeQueueRead === 'unavailable' && writing()) notesRef.current?.scrollIntoView?.({ block: 'nearest' });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each read that fails
  }, [intakeQueueRead]);

  // Notices whose row is not listed (it left the filter, or is not loaded) are
  // drawn above the list, so a 409's words are not lost with their row.
  const listed = new Set(laidQueue.map((one) => one.id));
  const nameOf = (id: string) => pendingQueue.find((item) => item.id === id)?.itemName ?? rowNotices[id]?.name ?? heldCases[id]?.row.itemName ?? 'This case';
  const unlistedNotices = [
    ...Object.entries(promoteRefusals).filter(([id]) => !listed.has(id)).map(([id, text]) => ({ id: `promote-${id}`, about: id, text: `${nameOf(id)}: Promotion refused: ${text}` })),
    ...Object.entries(rowNotices).filter(([id]) => !listed.has(id)).map(([id, notice]) => ({ id: `row-${id}`, about: id, text: `${notice.name}: ${notice.text}` })),
    ...Object.entries(rowSays).filter(([id]) => !listed.has(id)).map(([id, said]) => ({ id: `says-${id}`, about: id, text: `${said.name}: ${said.text}` })),
  ];

  const statusOf = (item: IntakeItem, gone: boolean): IntakeStatus => (gone ? heldCases[item.id]?.result?.status ?? item.status : item.status);
  const countWords = (count: number | null) => (intakeQueueRead === 'loading' || !statusTotalsSettled ? '—' : count === null ? 'unavailable' : count);
  const readingNewFilter = queueReadFilter !== queueFilterStatus;
  const filterWords = (filter: 'ALL' | IntakeStatus) => (filter === 'ALL' ? 'cases' : `${STATUS_WORDS[filter].toLowerCase()} cases`);

  // The picked case's panel, with its Notes. In the new look it stands in that case's own row, a finger from the buttons
  // that use the notes; it is in its own place while no case is picked, or the picked one is not on the screen.
  const onScreen = !intakeQueueNotRead && !readingNewFilter ? laidQueue : laidQueue.filter((one) => rowStays && one.id === selectedItemId);
  const panelInRow = glass && !panelStays && onScreen.some((one) => one.id === selectedItemId && (!one.gone || heldCases[one.id]?.kept));
  const picked = selectedItem ?? ((panelInRow || (glass && panelStays)) && selectedItemId ? heldCases[selectedItemId]?.row ?? null : null);
  /** The picked case's status, or null for one that has left the list and was not answered here. */
  const pickedStatus = selectedItem?.status ?? (selectedItemId ? heldCases[selectedItemId]?.result?.status : undefined) ?? null;
  const classificationPanel = () => (
    <>
      <h3 className="t-command" style={{ fontSize: 'var(--t-lg)' }}>Classification Panel</h3>
      {!picked ? (
        <p className="t-body mt-[var(--s4)]">Select an intake item via VIEW to classify and route it.</p>
      ) : (
        <div className="mt-[var(--s4)] space-y-[var(--s4)] text-[length:var(--t-sm)] text-[color:var(--bone-200)]">
          <p className="font-semibold text-[color:var(--brass-300)]">Selected: {picked.itemName}</p>
          {intakeQueueNotRead ? (
            // The item on screen is from an older read; its status is not known now.
            <p data-testid="panel-not-read">The queue could not be read just now, so the status of this case is not known here.</p>
          ) : pickedStatus === null ? null : (
            <p className={`badge ${statusBadge(pickedStatus).rung}`} data-testid="record-status">
              <i>{statusBadge(pickedStatus).glyph}</i>{STATUS_WORDS[pickedStatus]}
            </p>
          )}

          {picked.caseFacts ? <p data-testid="case-facts">{picked.caseFacts}</p> : null}

          {uploadAnswers[picked.intakeCaseId] ? (
            <div data-testid="upload-answer">
              <p>Classification: {uploadAnswers[picked.intakeCaseId].classification}</p>
              <p>Queue: {uploadAnswers[picked.intakeCaseId].routed_queue}</p>
              <p>Document type: {uploadAnswers[picked.intakeCaseId].document_type}</p>
            </div>
          ) : null}

          <label className="field">
            <span className="t-label mb-[var(--s2)] block">Notes</span>
            <textarea
                    ref={notesRef}
              value={typedNotes[picked.intakeCaseId] ?? ''}
              onChange={(event) => setNotesFor(picked.intakeCaseId, event.target.value)}
              className="textarea min-h-[89px]"
            />
          </label>
        </div>
      )}
    </>
  );

  const commandHints = ['merge', 'status', 'list', 'clear', 'summarize', 'approve', 'reject'];

  return (
    <RoleStandaloneView roleLabel="SHADOW Admin Console" routeLabel="/admin/shadow" allowedRoles={['admin', 'platform_owner']} showShellHeader={false} room="night">
      {/* ge-afterhours: Golden Era Visual 006 scope. The ONLY change on this
          route is this one class -- the single overhead lamp, the brass corner
          brackets, the night board face and the engraved legends all live in
          scoped CSS under .ge-afterhours in
          design-system/current/ppbf-golden-era.css. No control on this console
          was added, removed, renamed or re-gated; SHADOW decision authority,
          the intake-write refusal and every review gate are untouched.
          FUNCTIONAL_CHANGES: NONE. */}
      <main className={glass ? o.room : 'ge-afterhours grid gap-[var(--s5)] xl:grid-cols-[1.25fr_0.95fr]'}>
        {/* The page had no heading at all: the shell header is off for this
            room (F-024). Same words as the shell's role label. */}
        <h1 className={glass ? undefined : 't-command col-span-full m-0'} style={glass ? undefined : { fontSize: 'var(--t-xl)' }}>SHADOW Admin Console</h1>
        {/* ── SHADOW Growth Metrics ─────────────────────────────────── */}
        {gymReads === true ? renderMetricsPanel(growthMetrics, metricsLoading, metricsError, glass) : null}
        {/* ── SHADOW Learning Review (human approval gate) ──────────── */}
        {renderFeedbackReviewPanel({
          summary: feedbackSummary,
          reviewQueue: feedbackReviewQueue,
          retryQueue: feedbackRetryQueue,
          queueRead: feedbackQueueRead,
          loading: feedbackLoading,
          error: feedbackError,
          pendingFeedbackIds: feedbackPendingIds,
          itemErrors: feedbackItemErrors,
          held: heldReviews,
          glass,
          answered: onFeedback.answered,
          reviewRefusal: intakeWriteRefusal,
          onReview: (item, decision) => {
            void handleFeedbackReview(item, decision);
          },
          onRefresh: () => {
            setFeedbackItemErrors({});
            setHeldReviews((current) => Object.fromEntries(Object.entries(current).filter(([, one]) => feedbackPendingIds.includes(one.row.feedback_id))));
            void refreshShadowFeedbackReviews().catch((error) => {
              setFeedbackError(
                error instanceof Error ? error.message : 'Failed to load SHADOW feedback review queue',
              );
            });
          },
        })}
        {/* ── Library Review Flags (negative-outcome verdicts) ─────── */}
        <LibraryReviewFlagsPanel />

        {gymReads === true ? <FeatureUnlockPanel /> : null}
        {/* A riveted brass frame is the Front Office's Feel line -- .rivet--tl
            appears on eleven other /admin/* office surfaces, so this console
            was sharing its frame vocabulary with /admin/people. ppbf.css also
            limits rivets to one ceremonial rivet per screen, and this one
            carried four. The instrument panel the log stream already uses is
            the right material for the room, so it is extended to hold the
            whole console. */}
        <section className={glass ? o.order : 'mat-slate space-y-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s5)]'} data-paper={glass ? '' : undefined}>
          <div className={glass ? `${o.head} ${o.title}` : 'mb-[var(--s5)] border-b border-[color:rgb(var(--brass-400-rgb)_/_.2)] pb-[var(--s4)]'}>
            <p className="t-eyebrow">AI/ML Telemetry Scout</p>
            <h2 className="t-command mt-[var(--s3)]" style={{ fontSize: 'var(--t-xl)' }}>SHADOW Data Intake + Command Console</h2>
            <p className="t-body mt-[var(--s3)]">
              Import, classify, stage, and review external data before it enters the PPBF system.
            </p>
          </div>

          <section className={glass ? o.part : 'rounded-[var(--r-md)] border border-[color:rgba(230,227,214,.16)] bg-[rgba(0,0,0,.25)] p-[var(--s4)]'}>
            <div className={glass ? o.counts : 'mb-[var(--s4)] flex flex-wrap gap-[var(--s4)] font-mono text-[length:var(--t-xs)] uppercase tracking-[0.14em] text-[color:var(--brass-300)]'}>
              <span>Pending: {countWords(statusTotals.pending)}</span>
              <span>Approved: {countWords(statusTotals.approved)}</span>
            </div>
            <div className={glass ? o.book : 'max-h-[500px] space-y-3 overflow-y-auto pr-1'}>
              {consoleLogs.map((log) => (
                <article key={log.id} className={glass ? `t-data ${o.line}` : 't-data border border-[color:rgba(230,227,214,.16)] bg-[rgba(0,0,0,.25)] p-[var(--s4)] leading-6'}>
                  <p className="text-[color:var(--brass-300)]">[{log.timestamp}]</p>
                  <p>SOURCE: {log.source}</p>
                  <p>TYPE: {log.dataType}</p>
                  <p>STATUS: {log.status}</p>
                  <p>MESSAGE: {log.message}</p>
                  <p>DESTINATION: {log.destination ?? 'Unknown'}</p>
                </article>
              ))}
              <div ref={logsEndRef} data-about={glass ? 'log' : undefined} />
            </div>
          </section>

          <section className={glass ? o.part : 'mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]'}>
            <p className="t-command mb-[var(--s4)]">Command Bar</p>
            <div className="mb-3 flex flex-wrap gap-2">
              {commandHints.map((hint) => (
                <button
                  key={hint}
                  type="button"
                  onClick={() => setCommandInput(hint)}
                  className="btn--lever min-h-[44px]"
                >
                  {hint}
                </button>
              ))}
            </div>
            <p className="t-muted mb-[var(--s4)] font-mono">
              Shortcuts: V view, A approve, R reject{INTAKE_IMPORT_OFFERED ? ', I import' : ''} on selected item.
            </p>
            <form onSubmit={handleCommandSubmit} className="flex flex-wrap gap-3">
              <input
                type="text"
                value={commandInput}
                onChange={(e) => setCommandInput(e.target.value)}
                onKeyDown={(event) => {
                  if (event.ctrlKey && event.key === 'Enter') {
                    event.preventDefault();
                    const form = event.currentTarget.form;
                    if (form) {
                      form.requestSubmit();
                    }
                  }
                }}
                placeholder="merge | status | list | clear | summarize | approve | reject"
                className={glass ? `input font-mono ${o.command}` : 'input min-w-[280px] flex-1 font-mono'}
              />
              <button
                type="submit"
                className="btn"
              >
                Submit Command
              </button>
            </form>
          </section>

          {gymReads === true ? (
          <section className={glass ? o.part : 'mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]'}>
            <div className={glass ? o.head : 'mb-[var(--s4)] flex items-center justify-between gap-[var(--s4)]'}>
              <h3 className="t-command" style={{ fontSize: 'var(--t-md)' }}>PENDING IMPORT QUEUE</h3>
              <p className="t-eyebrow">Backed by SHADOW review projection</p>
            </div>

            <div className="mb-4 grid gap-2 md:grid-cols-2">
              <label className="field">
                <span className="t-label mb-[var(--s2)] block">Filter Status</span>
                <select
                  value={queueFilterStatus}
                  onChange={(event) => changeQueueFilter(event.target.value as 'ALL' | IntakeStatus)}
                  className="select"
                >
                  <option value="ALL">ALL</option>
                  <option value="Pending">Pending</option>
                  <option value="Approved">Approved</option>
                  <option value="Rejected">Rejected</option>
                  <option value="Imported">Imported</option>
                </select>
              </label>
              <label className="field">
                <span className="t-label mb-[var(--s2)] block">Sort</span>
                <select
                  value={queueSort}
                  onChange={(event) => { setQueueSort(event.target.value as QueueSort); setHeldCases({}); }}
                  className="select"
                >
                  <option value="newest">Newest First</option>
                  <option value="oldest">Oldest First</option>
                  <option value="status">Status A-Z</option>
                </select>
              </label>
            </div>

            {intakeQueueNotRead ? (
              <>
                <p className="t-body">{intakeQueueNotRead}</p>
                {/* The rows are not on screen, so what an Approve, Reject or Import just said shows here. */}
                {[...Object.entries(rowNotices), ...Object.entries(rowSays)].map(([caseId, notice], index) => (
                  <p key={`${caseId}-${index}`} ref={glass ? onCase.answered : undefined} data-about={glass ? caseId : undefined} role="alert" data-testid="row-notice" className={glass ? o.says : 'mt-[var(--s3)] text-[length:var(--t-xs)] text-[color:var(--brass-300)]'}>
                    {notice.name}: {notice.text}
                  </p>
                ))}
              </>
            ) : (
              <>
              <p ref={queueShownRef} tabIndex={-1} data-testid="queue-shown" className="t-eyebrow mb-[var(--s3)]">
                {readingNewFilter
                  ? `Reading the ${filterWords(queueFilterStatus)}…`
                  : `Showing ${pendingQueue.length} of ${queueTotal ?? pendingQueue.length} ${filterWords(queueFilterStatus)}`}
                {!readingNewFilter && queueSort !== 'newest' && queueTotal !== null && pendingQueue.length < queueTotal
                  ? `. Sorted among the ${pendingQueue.length} shown; ${queueTotal - pendingQueue.length} older are not loaded.`
                  : ''}
              </p>
              {unlistedNotices.map((notice) => (
                <p key={notice.id} ref={glass ? onCase.answered : undefined} data-about={glass ? notice.about : undefined} role="alert" data-testid="row-notice" className={glass ? o.says : 'mb-[var(--s3)] text-[length:var(--t-xs)] text-[color:var(--brass-300)]'}>
                  {notice.text}
                </p>
              ))}
              </>
            )}
            {onScreen.length > 0 ? (
              <div ref={queueListRef} className="space-y-3">
                {onScreen.map(({ row: item, gone }) => (
                  <article
                    key={item.id}
                    data-row-key={item.id}
                    tabIndex={-1}
                    className={glass ? `${o.item} ${selectedItemId === item.id ? o.picked : ''}` : `rounded-[var(--r-md)] border p-[var(--s4)] ${selectedItemId === item.id ? 'border-[color:var(--brass-300)] bg-[var(--hide-800)]' : 'border-[color:var(--hide-700)] bg-[var(--hide-900)]'}`}
                  >
                    <div className="grid gap-2 text-[length:var(--t-sm)] text-[color:var(--bone-200)] md:grid-cols-2">
                      <p><span className="font-semibold text-[color:var(--brass-300)]">Item Name:</span> {item.itemName}</p>
                      <p><span className="font-semibold text-[color:var(--brass-300)]">Source:</span> {item.source}</p>
                      {/* A case that has left the list has the status the server gave it, or none that is known here. */}
                      {!intakeQueueNotRead && (!gone || heldCases[item.id]?.result) ? (
                      <>
                      <p>
                        <span className="font-semibold text-[color:var(--brass-300)]">Status:</span>{' '}
                        <span className={`badge ${statusBadge(statusOf(item, gone)).rung}`}><i>{statusBadge(statusOf(item, gone)).glyph}</i>{statusOf(item, gone)}</span>
                      </p>
                      <p><span className="font-semibold text-[color:var(--brass-300)]">Review Needed:</span> {(gone ? false : item.reviewNeeded) ? 'Yes' : 'No'}</p>
                      </>
                      ) : null}
                      <p className="md:col-span-2"><span className="font-semibold text-[color:var(--brass-300)]">Timestamp:</span> {item.timestamp}</p>
                    </div>

                    {gone || intakeQueueNotRead ? null : (
                    <div className="mt-3 flex flex-wrap gap-2">
                      {(['VIEW', 'APPROVE', 'REJECT', 'IMPORT'] as const).filter((action) => action !== 'IMPORT' || INTAKE_IMPORT_OFFERED).map((action) => (
                        <button
                          key={action}
                          type="button"
                          onClick={() => void handleItemAction(item.id, action)}
                          disabled={
                            (action !== 'VIEW' && Boolean(intakeWriteRefusal))
                            || (action === 'IMPORT' && item.status !== 'Approved')
                          }
                          aria-disabled={glass && action !== 'VIEW' ? casesOut.includes(item.id) || isDone(item, action) : undefined}
                          className="btn--lever min-h-[44px]"
                        >
                          {action}
                        </button>
                      ))}
                    </div>
                    )}
                    {heldCases[item.id]?.result ? (
                      <p ref={onCase.answered} data-about={item.id} role="status" className={o.noted}>{heldCases[item.id].result?.text}</p>
                    ) : null}
                    {intakeWriteRefusal && !gone ? (
                      <p className={glass ? o.says : 'mt-[var(--s3)] text-[length:var(--t-xs)] text-[color:var(--brass-300)]'}>{intakeWriteRefusal}</p>
                    ) : null}
                    {promoteRefusals[item.id] && !intakeQueueNotRead ? (
                      <p ref={glass ? onCase.answered : undefined} data-about={glass ? item.id : undefined} role="alert" data-testid="promote-refusal" className={glass ? o.says : 'mt-[var(--s3)] text-[length:var(--t-xs)] text-[color:var(--brass-300)]'}>
                        {gone ? `${item.itemName}: ` : ''}Promotion refused: {promoteRefusals[item.id]}
                      </p>
                    ) : null}
                    {rowNotices[item.id] && !intakeQueueNotRead ? (
                      <p ref={glass ? onCase.answered : undefined} data-about={glass ? item.id : undefined} role="alert" data-testid="row-notice" className={glass ? o.says : 'mt-[var(--s3)] text-[length:var(--t-xs)] text-[color:var(--brass-300)]'}>
                        {gone ? `${item.itemName}: ` : ''}{rowNotices[item.id].text}
                      </p>
                    ) : null}
                    {rowSays[item.id] && !intakeQueueNotRead ? (
                      <p ref={onCase.answered} data-about={item.id} role="alert" className={o.says}>{rowSays[item.id].text}</p>
                    ) : null}
                    {panelInRow && item.id === selectedItemId ? <div className={o.panel}>{classificationPanel()}</div> : null}
                    {item.reviewNeeded && !gone && !intakeQueueNotRead && !intakeWriteRefusal ? <CaseDocumentsPanel intakeCaseId={item.intakeCaseId} /> : null}
                  </article>
                ))}
              </div>
              ) : null}
            {intakeQueueNotRead ? null : (
              <>
              {!readingNewFilter && filteredSortedQueue.length === 0 ? (
                <p className="t-body">
                  {queueFilterStatus === 'ALL'
                    ? 'No pending intake items. Use Upload File to create staging entries.'
                    : 'No cases with this status.'}
                </p>
              ) : null}
              {!readingNewFilter && queueTotal !== null && pendingQueue.length < queueTotal ? (
                <div className="mt-[var(--s4)] space-y-[var(--s2)]">
                  <button
                    type="button"
                    onClick={() => void loadOlderCases()}
                    aria-disabled={olderRead === 'loading' || queueRereading}
                    className="btn btn--ghost"
                  >
                    {olderRead === 'loading' ? 'Reading older cases…' : 'Show older'}
                  </button>
                  {olderRead === 'failed' ? (
                    <p role="alert" className={glass ? o.says : 'text-[length:var(--t-xs)] text-[color:var(--brass-300)]'}>
                      The older cases could not be read. The cases above are still as read.
                    </p>
                  ) : null}
                </div>
              ) : null}
              </>
            )}
          </section>
          ) : null}
        </section>

        <aside className={glass ? o.side : 'space-y-[var(--s4)]'}>
          <section className={glass ? o.order : 'mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s4)]'} data-paper={glass ? '' : undefined}>
            <p className="t-eyebrow">Data Intake Sources</p>
            <h3 className="t-command mt-[var(--s3)]" style={{ fontSize: 'var(--t-lg)' }}>External Sources</h3>

            {intakeWriteRefusal ? (
              <p className={glass ? o.drop : 'mt-[var(--s4)] rounded-[var(--r-md)] border-2 border-dashed border-[color:rgb(var(--brass-400-rgb)_/_.42)] bg-[var(--hide-900)] p-[var(--s4)] text-[length:var(--t-xs)] leading-6 text-[color:var(--brass-300)]'}>
                {intakeWriteRefusal}
              </p>
            ) : (
              <div
                className={glass ? `${o.drop} ${isDragOver ? o.over : ''}` : `mt-[var(--s4)] space-y-[var(--s3)] rounded-[var(--r-md)] border-2 border-dashed p-[var(--s4)] transition ${
                  isDragOver ? 'border-[color:var(--brass-300)] bg-[var(--hide-700)]' : 'border-[color:rgb(var(--brass-400-rgb)_/_.42)] bg-[var(--hide-900)]'
                }`}
                onDragOver={(event) => {
                  event.preventDefault();
                  setIsDragOver(true);
                }}
                onDragLeave={() => setIsDragOver(false)}
                onDrop={handleFileDrop}
              >
                <p className="t-eyebrow">
                  Drop PDF here or use the upload button
                </p>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".pdf,application/pdf"
                  onChange={handleFileUploadChange}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={handleUploadButtonClick}
                  disabled={isUploading}
                  className="btn w-full"
                >
                  {isUploading ? 'Processing PDF...' : 'Upload PDF'}
                </button>
                {uploadedFileName && <p className="t-body">Last staged file: {uploadedFileName}</p>}
                {uploadError && <p ref={glass ? onCase.answered : undefined} data-about={glass ? 'upload' : undefined} role="alert" className="alert alert--warning"><span className="alert-icon">▲</span><span className="alert-msg">{uploadError}</span></p>}
                {uploadNotice && <p ref={glass ? onCase.answered : undefined} data-about={glass ? 'upload' : undefined} role="status" data-testid="upload-notice" className="alert alert--warning"><span className="alert-icon">▲</span><span className="alert-msg">{uploadNotice}</span></p>}
                {lastIngestSummary && (
                  <div className={glass ? `t-data ${o.item}` : 't-data border border-[color:var(--hide-700)] bg-[var(--hide-900)] p-[var(--s3)]'}>
                    <p>Intake Case: {lastIngestSummary.intake_case_id}</p>
                    <p>Intake Document: {lastIngestSummary.intake_document_id}</p>
                    <p>Classification: {lastIngestSummary.classification}</p>
                    <p>Queue: {lastIngestSummary.routed_queue}</p>
                    <p>Review Status: {lastIngestSummary.review_status}</p>
                  </div>
                )}
              </div>
            )}
          </section>

          {panelInRow ? null : (
          <section className={glass ? o.order : 'mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s4)]'} data-paper={glass ? '' : undefined}>
            {classificationPanel()}
          </section>
          )}

          <section className={glass ? o.order : 'mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s4)]'} data-paper={glass ? '' : undefined}>
            <button
              type="button"
              onClick={() => setShowTelemetry((current) => !current)}
              className="btn--lever min-h-[44px] w-full justify-center"
            >
              {showTelemetry ? 'Hide' : 'Show'} {gymReads === true ? 'telemetry and authority streams' : 'telemetry stream'}
            </button>
            {showTelemetry && (
              <div className={glass ? o.streams : 'mt-[var(--s4)] max-h-[220px] space-y-[var(--s3)] overflow-y-auto border border-[color:var(--hide-700)] bg-[var(--hide-900)] p-[var(--s3)] font-mono text-[length:var(--t-xs)] text-[color:var(--brass-300)]'}>
                {telemetryEvents.length === 0 && <p className="t-muted p-[var(--s3)]">No telemetry events yet.</p>}
                {telemetryEvents.map((event, index) => (
                  <pre key={`${event.timestamp}-${index}`} className={glass ? `t-data ${o.printed}` : 't-data whitespace-pre-wrap border border-[color:var(--hide-600)] bg-[var(--hide-950)] p-[var(--s3)]'}>
{JSON.stringify(event, null, 2)}
                  </pre>
                ))}

                <div className="border-t border-[color:rgb(var(--brass-400-rgb)_/_.28)] pt-[var(--s3)]">
                  <p className="t-eyebrow mb-[var(--s3)]">SHADOW telemetry read model</p>
                  {shadowTelemetryRead === 'unavailable' ? (
                    <p className="t-muted p-[var(--s3)]">SHADOW telemetry could not be loaded. Unavailable, not empty.</p>
                  ) : shadowTelemetryRead === 'loading' ? (
                    <p className="t-muted p-[var(--s3)]">Loading…</p>
                  ) : shadowTelemetry.length === 0 ? (
                    <p className="t-muted p-[var(--s3)]">No SHADOW telemetry events returned.</p>
                  ) : null}
                  {shadowTelemetryRead === 'loaded' && shadowTelemetry.map((event) => (
                    <pre key={`shadow-telemetry-${event.shadow_telemetry_event_id}`} className={glass ? `t-data ${o.printed}` : 't-data whitespace-pre-wrap border border-[color:var(--hide-600)] bg-[var(--hide-950)] p-[var(--s3)]'}>
{JSON.stringify(event, null, 2)}
                    </pre>
                  ))}
                </div>

                {gymReads === true ? (
                <div className="border-t border-[color:rgb(var(--brass-400-rgb)_/_.28)] pt-[var(--s3)]">
                  <p className="t-eyebrow mb-[var(--s3)]">SHADOW authority read model</p>
                  {shadowAuthorityRead === 'unavailable' ? (
                    <p className="t-muted p-[var(--s3)]">SHADOW authority checks could not be loaded. Unavailable, not empty.</p>
                  ) : shadowAuthorityRead === 'loading' ? (
                    <p className="t-muted p-[var(--s3)]">Loading…</p>
                  ) : shadowAuthorityChecks.length === 0 ? (
                    <p className="t-muted p-[var(--s3)]">No SHADOW authority checks returned.</p>
                  ) : null}
                  {shadowAuthorityRead === 'loaded' && shadowAuthorityChecks.map((check) => (
                    <pre key={`shadow-authority-${check.authority_check_id}`} className={glass ? `t-data ${o.printed}` : 't-data whitespace-pre-wrap border border-[color:var(--hide-600)] bg-[var(--hide-950)] p-[var(--s3)]'}>
{JSON.stringify(check, null, 2)}
                    </pre>
                  ))}
                </div>
                ) : null}
              </div>
            )}
          </section>

          <div className={glass ? o.doors : 'flex gap-[var(--s3)] pt-[var(--s3)]'}>
            {/* /admin is a per-gym notice for the platform owner; its exit is its own desk. */}
            {pilotSession.role === 'platform_owner' ? (
              <Link
                href="/admin/platform"
                className="btn btn--ghost flex-1"
              >
                Omega
              </Link>
            ) : (
              <Link
                href="/admin"
                className="btn btn--ghost flex-1"
              >
                Capabilities
              </Link>
            )}
            <Link
              href="/shadow"
              className="btn btn--ghost flex-1"
            >
              SHADOW
            </Link>
          </div>
        </aside>
      </main>
    </RoleStandaloneView>
  );
}
