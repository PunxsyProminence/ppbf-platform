'use client';

import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import Link from 'next/link';
import DevelopmentPipelineBanner from '@/components/DevelopmentPipelineBanner';
import { useRoomLook } from '@/components/look/roomLook';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import ShadowChatButton from '@/components/ShadowChatButton';
import { isOrganizationAdminSessionRole, usePilotSession, type PilotSessionRole } from '@/components/usePilotSession';
import { visibleDoors } from '@/components/buildingMap';
import { getRoleSessionSnapshot, subscribeRoleSession } from '@/components/roleSession';
import { apiBase } from '@/lib/apiBase';
import { newIntakeRequestId } from '@/src/client/libraryTextIntake';
import LibraryTextIntakePanel, { SHELF_WORDS, type LibraryTextIntakeSource } from './LibraryTextIntakePanel';
import LibrarySourcePicker, { LIBRARY_SOURCE_PICKER_CAP } from './LibrarySourcePicker';
import ProvenanceFields from './ProvenanceFields';
import {
  EMPTY_PROVENANCE_DRAFT,
  buildProvenanceRegistration,
  savedProvenanceLines,
} from './researchProvenanceForm';
import {
  RESEARCH_CLASSIFICATION_DOMAINS,
  researchClassificationLabel,
} from '@/src/shared/researchClassification';
import {
  evidenceReviewLine,
  requirementRecordLine,
  type EvidenceApprovalState,
  type EvidenceVerificationState,
} from './researchLabels';
import s from './ReadingDesk.module.css';

interface ShadowResearchItem {
  event_id: number;
  requirement: string | null;
  knowledge_gap: string | null;
  evidence_label: string | null;
  source_status: string;
  review_state: 'pending_review' | 'approved' | 'rejected' | 'promoted' | 'unknown';
  source_event_name: string;
  created_at: string;
}

interface ShadowResearchRequirement {
  research_requirement_id: number;
  source_event_name: string;
  source_entity_type: string;
  source_entity_id: string;
  research_requirement: string;
  knowledge_gap: string;
  evidence_label: string | null;
  source_status: string;
  source_confidence_tier: string;
  source_verification_state: string;
  status: 'open' | 'resolved';
  created_at: string;
  /** Staff rows only; read to keep an athlete's id off the page (researchLabels.ts). */
  subject_id?: string | null;
  created_by_account_id?: string;
  /** The closing record the server wrote on resolve (#1467). */
  metadata?: { closing_note?: string | null; closing_submission_id?: string | null; [key: string]: unknown };
}

/* Only coaches and organization admins close a research requirement (Jason
   2026-10-06: "Staff only" for the gym's questions; "Family reads, staff
   closes" for rows about a child). The server refuses anyone else, so the
   button is not offered to them. */
function mayOfferResolve(role: PilotSessionRole | null): boolean {
  return role === 'coach' || isOrganizationAdminSessionRole(role);
}

/* Filing one is staff work too: the requirements POST refuses everyone but
   coaches and organization admins (isResearchStaff), so the form is not offered
   to a parent, athlete, volunteer or staff seat. The list below it stays for
   whoever the server lets read it. */
function mayFileRequirement(role: PilotSessionRole | null): boolean {
  return mayOfferResolve(role);
}

/* A coach reads the source list to attach a source to a requirement
   (OD-2026-10-08-005 A-Q13); registering sources and adding their text stay
   with the curators, whom the sources POST alone admits. */
function mayCurateLibrary(role: PilotSessionRole | null): boolean {
  return isOrganizationAdminSessionRole(role) || role === 'platform_owner';
}

/* Law 3: a review state is a queue outcome -- glyph + uppercase label on the
   status ladder, never a bare lowercase word or colour alone. */
const REVIEW_STATE_BADGES: Record<ShadowResearchItem['review_state'], { className: string; glyph: string; label: string }> = {
  pending_review: { className: 'badge badge--monitor', glyph: '◉', label: 'Pending Review' },
  approved: { className: 'badge badge--cleared', glyph: '✓', label: 'Approved' },
  rejected: { className: 'badge badge--restricted', glyph: '▲', label: 'Rejected' },
  promoted: { className: 'badge badge--cleared', glyph: '✓', label: 'Promoted' },
  /* The sheet's own administrative rung (badge--filed) replaced the
     hand-rolled chip this entry used to carry -- same ◌, same job. */
  unknown: { className: 'badge badge--filed', glyph: '◌', label: 'Unknown' },
};

/* A paper-ground caption label. The sheet's .t-label is tuned for leather
   (bone ink); on paper the same caption needs dark ink. */
const PAPER_LABEL = 'font-mono text-[length:var(--t-xs)] font-bold uppercase tracking-[0.13em] text-[color:var(--hide-600)]';

/* Issue #345's answer-state ladder, computed server-side from the submission
   links. Deliberately incapable of 'resolved' on its own: that rung reads
   the requirement's own status, which only the human Mark Resolved changes. */
type AnswerState = 'needs_evidence' | 'sources_submitted' | 'evidence_under_review' | 'partially_answered' | 'resolved';

const ANSWER_STATE_BADGES: Record<AnswerState, { className: string; glyph: string; label: string }> = {
  needs_evidence: { className: 'badge badge--restricted', glyph: '▲', label: 'Needs Evidence' },
  sources_submitted: { className: 'badge badge--monitor', glyph: '◉', label: 'Sources Submitted' },
  evidence_under_review: { className: 'badge badge--monitor', glyph: '◉', label: 'Evidence Under Review' },
  partially_answered: { className: 'badge badge--restricted', glyph: '▲', label: 'Partially Answered' },
  resolved: { className: 'badge badge--cleared', glyph: '✓', label: 'Resolved' },
};

/* One source submitted against a requirement, as the submissions GET returns
   it, and its applicability verdict from /research/review. */
type ApplicabilityState = 'unreviewed' | 'responsive' | 'partially_responsive' | 'not_responsive' | 'duplicate';

interface RequirementSubmission {
  submission_id: string;
  source_id: string;
  applicability_state: ApplicabilityState;
  review_note: string;
}

const APPLICABILITY_LABEL: Record<ApplicabilityState, string> = {
  unreviewed: 'Unreviewed',
  responsive: 'Responsive',
  partially_responsive: 'Partially Responsive',
  not_responsive: 'Not Responsive',
  duplicate: 'Duplicate',
};

interface LibrarySourceOption {
  source_id: string;
  title: string;
  source_type: string;
  metadata?: { general_research?: boolean; classification_domain?: string; provenance?: unknown };
  /** The journal and the full publication date (#345 R29); shown read-only on a general source. */
  publisher?: string | null;
  publication_date?: string | null;
  /** Passed through to the intake panel (#1468). */
  excerpt_budget?: LibraryTextIntakeSource['excerpt_budget'];
  /** The source's own evidence review, as /research/review shows it. */
  approval_state?: EvidenceApprovalState;
  verification_state?: EvidenceVerificationState;
}

// The sources route returns at most this many rows per request.
const SOURCES_PAGE_SIZE = 200;
// Research requirements per page (F-025).
const REQUIREMENTS_PAGE_SIZE = 50;
// The submissions route's batch read takes at most this many ids.
const ANSWER_STATES_BATCH = 200;

/* #345's three workflows as tabs (PROPOSED labels). The choice is a
   per-viewer convenience kept in this browser only. */
type ResearchTab = 'needs_evidence' | 'general_research' | 'intake';
const RESEARCH_TABS: ReadonlyArray<{ key: ResearchTab; label: string }> = [
  { key: 'needs_evidence', label: 'Needs Evidence' },
  { key: 'general_research', label: 'General Research' },
  { key: 'intake', label: 'Intake Cards' },
];
const RESEARCH_TAB_STORAGE_KEY = 'ppbf.research.tab';

function isResearchTab(value: unknown): value is ResearchTab {
  return RESEARCH_TABS.some((tab) => tab.key === value);
}

function readStoredResearchTab(): ResearchTab {
  try {
    const saved = window.localStorage.getItem(RESEARCH_TAB_STORAGE_KEY);
    return isResearchTab(saved) ? saved : 'needs_evidence';
  } catch {
    return 'needs_evidence';
  }
}

function subscribeToStorage(onChange: () => void) {
  window.addEventListener('storage', onChange);
  return () => window.removeEventListener('storage', onChange);
}

// RINT-05b. Approved by Jason in the RINT-05b lane, 2026-10-03.
const PLATFORM_SHELF_LABEL = 'Platform shelf (every gym reads this)';

const GENERAL_SOURCE_TYPES = [
  'peer_reviewed', 'clinical_guideline', 'governing_body', 'textbook', 'media', 'other',
] as const;

// L54 (audit 2026-10-17 item 3): what a registration says when its answer was
// lost, when a retry found the saved source, and when the URL is taken.
// Accepted by Overwatch 2026-10-18.
const SOURCE_REGISTRATION_WORDS = {
  recovered: 'Source registered. The first answer was lost; the retry found the saved source instead of adding a second one.',
  unconfirmed: 'The Library did not confirm the registration. Press Register general research again: it finds the saved source instead of adding a second one.',
  urlTaken: (title: string) => `This URL is already registered as "${title}". Choose it from the source list.`,
  // PROPOSED (#345 D2): the paper's DOI or PMID is already on the shelf.
  publicationTaken: (title: string) =>
    `This paper is already registered as "${title}" (same DOI or PMID). Choose it from the source list.`,
  // PROPOSED (L54 review): unlocks the form for a different registration.
  startOver: 'Start a different registration',
};

// PROPOSED (#345 PR "F"): the doors under Answer a Gap. Registering and filing
// are the curators' (OD-2026-10-08-005 A-Q13); a coach only attaches.
const GAP_DOOR_WORDS = {
  register: 'Register a new source for this gap',
  registerHelp: 'Registers the source in the Library and chooses it above. It answers nothing until you submit it and evidence review says so.',
  filePdf: 'File its PDF',
  chooseHeld: 'Choose that source instead',
  chosen: (title: string) => `"${title}" is chosen above. Submit it to attach it to this gap; it answers nothing until evidence review says so.`,
};

/** In the new look the tabs and what is on them lie on the reading desk; in the old one nothing stands round them. */
function OnTheDesk({ drawn, children }: { readonly drawn: boolean; readonly children: ReactNode }) {
  return drawn ? <div className={s.desk}><div className={`${s.ground} ${s.inbox}`}>{children}</div></div> : children;
}

/** The panel that takes a source's text keeps its own shared parts; in the new look its small print is set bigger. */
function OnASheet({ drawn, children }: { readonly drawn: boolean; readonly children: ReactNode }) {
  return drawn ? <div className={s.textin}>{children}</div> : children;
}

export default function ResearchIntakePage() {
  // The page's own drawing in the new look: the reading desk that /research/chat and /research/review share. One page, two
  // drawings: the reads, the actions and the words are the same lines below. What SHADOW wrote down by itself is on cards
  // off a machine; a question somebody asked is on a card in a brass frame.
  const newLook = useRoomLook('researchDesk') === 'new';
  const hang = (old: string, desk: string, paper = false) =>
    newLook ? { className: desk, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
  const heading = newLook ? { className: 't-command' } : { className: 't-command', style: { fontSize: 'var(--t-md)' } };
  // RINT-05b (OD-2026-10-02-013 1B; OD-2026-10-02-015 D2/D3). The platform
  // owner's curator block works the platform shelf and only that shelf: every
  // Library read and write below names shelf 'platform' for it, and the
  // server refuses it a gym-shelf write. Every other curator names no shelf
  // and sends exactly what it sent before.
  const session = usePilotSession();
  const sessionReady = !session.loading;
  /* Evidence Review Queue is offered only when its door admits the reader:
     /evidence admits administrators and the platform owner, and this page
     admits coaches, staff, volunteers, athletes and parents too, whom both
     links bounced home (app scrub BOA-09; lane AS4-4D4E). Read from the
     building map's role, which RoleSessionGate persists, as the corridor
     reads it. This hides a link; /evidence keeps its own gate. */
  const doorRole = useSyncExternalStore(subscribeRoleSession, getRoleSessionSnapshot, () => null)?.role ?? null;
  const opensEvidence = visibleDoors(doorRole).some((door) => door.href === '/evidence');
  const onPlatformShelf = session.role === 'platform_owner';
  const shelfBody = onPlatformShelf ? { shelf: 'platform' as const } : {};
  const shelfQuery = onPlatformShelf ? '&shelf=platform' : '';
  // The remembered tab is read the way ThemeProvider reads its theme (an
  // external store, the server snapshot the default); a pick this visit wins.
  const storedTab = useSyncExternalStore(subscribeToStorage, readStoredResearchTab, () => 'needs_evidence' as ResearchTab);
  const [pickedTab, setPickedTab] = useState<ResearchTab | null>(null);
  const tab = pickedTab ?? storedTab;
  const setTab = (next: ResearchTab) => {
    setPickedTab(next);
    try {
      window.localStorage.setItem(RESEARCH_TAB_STORAGE_KEY, next);
    } catch {
      // Remembering the tab is a convenience only (private window, blocked site data).
    }
  };
  const [items, setItems] = useState<ShadowResearchItem[]>([]);
  const [projectionLoading, setProjectionLoading] = useState(true);
  const [requirements, setRequirements] = useState<ShadowResearchRequirement[]>([]);
  // F-025: the list arrives a page at a time; null once the server has no more.
  const [requirementsCursor, setRequirementsCursor] = useState<string | null>(null);
  const [requirementsLoadingMore, setRequirementsLoadingMore] = useState(false);
  // Lane BT, BOA-17: whether the first page of requirements came back, so an
  // empty list can say so and a failed read is never shown as "none".
  const [requirementsRead, setRequirementsRead] = useState<'loading' | 'ok' | 'unread'>('loading');
  const [errorMessage, setErrorMessage] = useState('');
  const [requirementDraft, setRequirementDraft] = useState({
    sourceEventName: 'MANUAL_RESEARCH_NOTE',
    sourceEntityType: 'manual_note',
    sourceEntityId: '',
    researchRequirement: '',
    knowledgeGap: '',
  });
  const [submitMessage, setSubmitMessage] = useState('');
  const [resolvingId, setResolvingId] = useState<number | null>(null);
  /* Closing needs a note (OD-2026-10-08-005 A-Q13): "Mark Resolved" opens
     one note field for that requirement; Resolve sends it. */
  const [closingId, setClosingIdState] = useState<number | null>(null);
  // Mirrors closingId for the async resolve: it settles against the row
  // that is open THEN, not the one that was open when it started.
  const closingIdRef = useRef<number | null>(null);
  const setClosingId = (id: number | null) => {
    closingIdRef.current = id;
    setClosingIdState(id);
  };
  const [closingNote, setClosingNote] = useState('');
  // ...or a submission reviewed Responsive on that requirement (A-Q13;
  // N6-02-Q1 A). '' means none picked.
  const [closingSubmissionId, setClosingSubmissionId] = useState('');
  const [closingError, setClosingError] = useState<string | null>(null);
  // The button that was pressed goes away with its field. In the new look the keyboard then goes to the card, which now says
  // Resolved: only when it was left on nothing, never from somebody who has gone on to something else.
  const [resolvedCard, setResolvedCard] = useState<{ id: number } | null>(null);
  useEffect(() => {
    if (!newLook || !resolvedCard || (document.activeElement && document.activeElement !== document.body)) return;
    document.getElementById(`research-requirement-${resolvedCard.id}`)?.focus();
  }, [newLook, resolvedCard]);
  // The sources submitted against each requirement, read on demand for staff
  // ('unread' when the read was refused or failed).
  const [submissionsFor, setSubmissionsFor] = useState<Record<number, RequirementSubmission[] | 'unread'>>({});
  const [submissionsShownFor, setSubmissionsShownFor] = useState<Record<number, boolean>>({});
  // Issue #345 slice 2: the computed ladder per requirement, the curator's
  // source list (null until the sources read succeeds -- a 403 simply leaves
  // the Answer-a-Gap panel unrendered, matching the POST's own gate), and
  // the per-requirement answer draft.
  const [answerStates, setAnswerStates] = useState<Record<string, AnswerState>>({});
  const [curatorSources, setCuratorSources] = useState<LibrarySourceOption[] | null>(null);
  // True when the shelf holds more sources than the picker loaded.
  const [curatorSourcesTruncated, setCuratorSourcesTruncated] = useState(false);
  // #345 PR "F": the door open under the card being answered, and the source a
  // refused registration says the shelf already holds (offered as the choice).
  const [gapDoor, setGapDoor] = useState<{ forId: number; kind: 'register' | 'file' } | null>(null);
  const [heldSource, setHeldSource] = useState<{ forId: number; source_id: string; title: string } | null>(null);
  const [answeringId, setAnsweringIdState] = useState<number | null>(null);
  // Mirrors answeringId for the async registration: a source registered under
  // one card is chosen only if that card is still the one being answered.
  const answeringIdRef = useRef<number | null>(null);
  // Counts each time the answer form is opened or shut, so a source answered late never shuts one opened since.
  const answerFormRef = useRef(0);
  const setAnsweringId = (id: number | null) => {
    answeringIdRef.current = id;
    answerFormRef.current += 1;
    setAnsweringIdState(id);
    setGapDoor(null);
    setHeldSource(null);
  };
  const [answerDraft, setAnswerDraft] = useState({ sourceId: '', doi: '', provider: '', note: '' });
  const [answerBusyIds, setAnswerBusyIds] = useState<ReadonlySet<number>>(new Set());
  // Scoped to one requirement so a message from card A never renders under
  // card B when several gaps are open at once.
  const [answerMessage, setAnswerMessage] = useState<{ forId: number; text: string } | null>(null);
  // Issue #345 workflow 3: general research intake. Classification is a
  // human-picked filing label in source metadata -- no gate, tier, or review
  // state is touched by anything in this section.
  const [generalDraft, setGeneralDraft] = useState({
    title: '', sourceType: 'peer_reviewed', url: '', classification: '', doi: '', provider: '', filename: '',
  });
  // #345 R29: the optional provenance block (collapsed; opened when it holds a refused value).
  const [provenanceDraft, setProvenanceDraft] = useState(EMPTY_PROVENANCE_DRAFT);
  const [provenanceOpen, setProvenanceOpen] = useState(false);
  const [generalBusy, setGeneralBusy] = useState(false);
  const [generalMessage, setGeneralMessage] = useState('');
  // In the new look what came back for a corrected label is said on that source's own card, under its id: never beside the
  // form, where an answer that comes late would read as being about the form or about another source.
  const [corrections, setCorrections] = useState<Record<string, string>>({});
  const sayCorrected = (sourceId: string, text: string) => {
    if (newLook) setCorrections((current) => ({ ...current, [sourceId]: text }));
    else if (text) setGeneralMessage(text);
  };
  // One id per registration, kept until the server confirms it (L54). A retry
  // after a lost answer sends the same id and gets the source already saved,
  // never a second one.
  const generalRequestIdRef = useRef<string | null>(null);
  // Set while a registration is unconfirmed: the form is locked so the retry
  // sends what the first request sent. An edited draft under the same id would
  // be answered with the source the first request saved, and the edit lost.
  const [generalUnconfirmed, setGeneralUnconfirmed] = useState(false);
  // Every source whose correction is on its way: one answered never lets go of another.
  const [reclassifyingIds, setReclassifyingIds] = useState<ReadonlySet<string>>(new Set());
  // The correction list reads a SERVER-FILTERED general-research page, not a
  // client-side sift of the newest-200 overall list -- in a corpus of
  // thousands, a general source would otherwise fall out of the window and
  // become uncorrectable from the workspace. The 200 cap now bounds general
  // registrations only, which are curator-entered and few.
  const [generalSources, setGeneralSources] = useState<LibrarySourceOption[]>([]);

  // The batch read takes at most 200 ids, so a longer loaded list is asked
  // for in parts; each answer is merged into what is already shown.
  const refreshAnswerStates = async (requirementIds: number[]) => {
    for (let start = 0; start < requirementIds.length; start += ANSWER_STATES_BATCH) {
      const ids = requirementIds.slice(start, start + ANSWER_STATES_BATCH);
      try {
        const response = await fetch(
          `${apiBase()}/api/pilot/shadow/research-submissions?research_requirement_ids=${ids.join(',')}`,
          { credentials: 'include' },
        );
        if (!response.ok) continue;
        const payload = (await response.json()) as { answer_states?: Record<string, AnswerState> };
        setAnswerStates((current) => ({ ...current, ...(payload.answer_states ?? {}) }));
      } catch {
        // The ladder is enrichment; the inbox stays useful without it.
      }
    }
  };

  const loadSubmissions = async (requirementId: number) => {
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/shadow/research-submissions?research_requirement_id=${requirementId}`,
        { credentials: 'include' },
      );
      if (!response.ok) throw new Error('unread');
      const payload = (await response.json()) as { items?: RequirementSubmission[] };
      const items = payload.items ?? [];
      setSubmissionsFor((current) => ({ ...current, [requirementId]: items }));
      // A pick that is no longer Responsive leaves the close, so Resolve is
      // never enabled by a choice the panel no longer shows.
      if (closingIdRef.current === requirementId) {
        setClosingSubmissionId((picked) => (
          items.some((item) => item.submission_id === picked && item.applicability_state === 'responsive') ? picked : ''
        ));
      }
    } catch {
      setSubmissionsFor((current) => ({ ...current, [requirementId]: 'unread' }));
    }
  };

  const sourceTitle = (sourceId: string) =>
    curatorSources?.find((source) => source.source_id === sourceId)?.title ?? sourceId;
  // A submitted source's own evidence review (#345). PROPOSED copy (the " · " join).
  const sourceEvidenceReview = (sourceId: string) => {
    const review = evidenceReviewLine(curatorSources?.find((source) => source.source_id === sourceId));
    return review ? ` · ${review}` : '';
  };

  const loadRequirementsPage = async (cursor: string | null) => {
    const query = cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`;
    const response = await fetch(
      `${apiBase()}/api/pilot/shadow/research-requirements?limit=${REQUIREMENTS_PAGE_SIZE}${query}`,
      { credentials: 'include' },
    );
    if (!response.ok) {
      throw new Error('Unable to load SHADOW research requirements.');
    }
    const payload = (await response.json()) as { items?: ShadowResearchRequirement[]; next_cursor?: string | null };
    return { items: payload.items ?? [], nextCursor: payload.next_cursor ?? null };
  };

  const handleLoadMoreRequirements = async () => {
    if (requirementsCursor === null || requirementsLoadingMore) return;
    setRequirementsLoadingMore(true);
    try {
      const next = await loadRequirementsPage(requirementsCursor);
      setRequirements((current) => {
        const shown = new Set(current.map((item) => item.research_requirement_id));
        return [...current, ...next.items.filter((item) => !shown.has(item.research_requirement_id))];
      });
      setRequirementsCursor(next.nextCursor);
      await refreshAnswerStates(next.items.map((item) => item.research_requirement_id));
    } catch {
      // The rows already shown stay; the button stays for another try.
    } finally {
      setRequirementsLoadingMore(false);
    }
  };

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/shadow/research-projection`, {
        credentials: 'include',
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ limit: 120 }),
        });

        if (!response.ok) {
          throw new Error('Unable to load SHADOW research projection.');
        }

        const payload = (await response.json()) as { items?: ShadowResearchItem[] };
        setItems(payload.items ?? []);
        setErrorMessage('');
      } catch (error) {
        setItems([]);
        setErrorMessage(error instanceof Error ? error.message : 'Unable to load SHADOW research projection.');
      } finally {
        setProjectionLoading(false);
      }
    })();
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const first = await loadRequirementsPage(null);
        setRequirements(first.items);
        setRequirementsCursor(first.nextCursor);
        setRequirementsRead('ok');
        await refreshAnswerStates(first.items.map((item) => item.research_requirement_id));
      } catch {
        setRequirements([]);
        setRequirementsCursor(null);
        setRequirementsRead('unread');
      }
    })();
  }, []);

  // One probe decides whether this viewer may attach a source: the sources
  // list is gated by the same roles as the submission POST (curators and
  // coaches), so a 403 here means the panel would be refused anyway and is
  // not rendered at all. The curator-only sections also check the role.
  const fetchSourcesPage = async (signal: AbortSignal | undefined, generalOnly: boolean, offset: number) => {
    const filter = generalOnly ? '&general_research=true' : '';
    const page = offset > 0 ? `&offset=${offset}` : '';
    const response = await fetch(
      `${apiBase()}/api/pilot/shadow/library/sources?limit=${SOURCES_PAGE_SIZE}${filter}${page}${shelfQuery}`,
      { credentials: 'include', signal },
    );
    if (!response.ok) return null;
    const payload = (await response.json()) as { sources?: LibrarySourceOption[]; items?: LibrarySourceOption[] };
    return payload.sources ?? payload.items ?? [];
  };

  // The picker's list: the newest LIBRARY_SOURCE_PICKER_CAP sources on the
  // shelf, a page at a time (RINT-05b; the route caps a page at 200). A shelf
  // with more says so in the picker instead of hiding the rest silently.
  const fetchSources = async (signal?: AbortSignal) => {
    const all: LibrarySourceOption[] = [];
    const seen = new Set<string>();
    // Offsets over a newest-first list shift when a source is registered
    // mid-read, so a row can come back twice; it is listed once.
    const add = (page: LibrarySourceOption[]) => {
      for (const source of page) {
        if (!seen.has(source.source_id)) {
          seen.add(source.source_id);
          all.push(source);
        }
      }
    };
    for (let offset = 0; offset < LIBRARY_SOURCE_PICKER_CAP; offset += SOURCES_PAGE_SIZE) {
      const page = await fetchSourcesPage(signal, false, offset);
      // A later page failing keeps what was loaded, and says the list is short.
      if (page === null) return offset === 0 ? null : { sources: all, truncated: true };
      add(page);
      if (page.length < SOURCES_PAGE_SIZE) return { sources: all, truncated: false };
    }
    // Every page came back full. Only a source past the cap makes the list
    // short; a shelf of exactly the cap is complete.
    const beyond = await fetchSourcesPage(signal, false, LIBRARY_SOURCE_PICKER_CAP);
    return { sources: all, truncated: beyond === null || beyond.length > 0 };
  };

  const generalReadsRef = useRef({ asked: 0, shown: 0 });
  const refreshCuratorSources = async (signal?: AbortSignal) => {
    const loaded = await fetchSources(signal);
    if (loaded !== null && !signal?.aborted) {
      setCuratorSources(loaded.sources);
      setCuratorSourcesTruncated(loaded.truncated);
    }
    return loaded;
  };

  // Two re-reads can come back in the other order: a list asked for before the one shown is not put over it.
  const refreshGeneralSources = async (signal?: AbortSignal) => {
    const asked = ++generalReadsRef.current.asked;
    const general = await fetchSourcesPage(signal, true, 0);
    if (general !== null && !signal?.aborted && asked > generalReadsRef.current.shown) {
      generalReadsRef.current.shown = asked;
      setGeneralSources(general);
    }
    return general;
  };

  // What was sent is in by now. A list that does not come back is said as that, never as a save that failed.
  const reread = async (saved: string, ...reads: readonly (() => Promise<unknown>)[]): Promise<string> => {
    try {
      for (const read of reads) if ((await read()) === null) throw new Error('not read');
      return saved;
    } catch {
      return `${saved} The list could not be read again, so this screen may not show it.`;
    }
  };

  useEffect(() => {
    // Wait for the session: the platform owner's reads must name its shelf.
    if (!sessionReady) return undefined;
    const controller = new AbortController();
    void (async () => {
      try {
        const loaded = await refreshCuratorSources(controller.signal);
        if (loaded !== null && !controller.signal.aborted) await refreshGeneralSources(controller.signal);
      } catch {
        // Not a curator (or offline, or unmounted): the read-only workspace stands.
      }
    })();
    return () => controller.abort();
    // shelfQuery follows onPlatformShelf; the fetch helpers are recreated each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionReady, onPlatformShelf]);

  // Open one door under the card being answered, or close it when pressed again.
  function toggleGapDoor(forId: number, kind: 'register' | 'file') {
    setGapDoor((open) => (open?.forId === forId && open.kind === kind ? null : { forId, kind }));
    setHeldSource(null);
    // A message left from the other tab must not greet the form; an unconfirmed one must stay.
    if (!generalUnconfirmed) setGeneralMessage('');
  }

  // Choose a source under Answer a Gap (#345 PR "F"): one just registered, or
  // the one a refusal says the shelf already holds. Only while that card is
  // still the one being answered; the list gets the source if its read missed it.
  function chooseGapSource(forRequirementId: number, source: LibrarySourceOption, recovered = false) {
    if (answeringIdRef.current !== forRequirementId) return;
    setCuratorSources((current) => (
      current && !current.some((item) => item.source_id === source.source_id) ? [source, ...current] : current
    ));
    setAnswerDraft((current) => ({ ...current, sourceId: source.source_id }));
    setHeldSource(null);
    // The form closes; a File panel the curator has since opened stays as it is.
    setGapDoor((open) => (open?.kind === 'register' ? null : open));
    setAnswerMessage({
      forId: forRequirementId,
      text: recovered ? `${GAP_DOOR_WORDS.chosen(source.title)} ${SOURCE_REGISTRATION_WORDS.recovered}` : GAP_DOOR_WORDS.chosen(source.title),
    });
  }

  // forRequirementId is set when the form was opened under Answer a Gap (#345 PR "F").
  async function handleRegisterGeneral(forRequirementId?: number) {
    if (!generalDraft.title.trim() || !generalDraft.classification) {
      setGeneralMessage('A title and a classification domain are required.');
      return;
    }
    setGeneralBusy(true);
    try {
      const provenance: Record<string, string> = {};
      if (generalDraft.doi.trim()) provenance.doi_or_pmid = generalDraft.doi.trim();
      if (generalDraft.provider.trim()) provenance.provider = generalDraft.provider.trim();
      if (generalDraft.filename.trim()) provenance.original_filename = generalDraft.filename.trim();
      // The contract's own check (researchProvenance.ts), before anything is sent.
      const registration = buildProvenanceRegistration(provenanceDraft, provenance);
      if (!registration.ok) {
        setGeneralMessage(registration.error);
        setProvenanceOpen(true);
        return;
      }
      generalRequestIdRef.current ??= newIntakeRequestId();

      let response: Response;
      try {
        response = await fetch(`${apiBase()}/api/pilot/shadow/library/sources`, {
          credentials: 'include',
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: generalDraft.title.trim(),
            source_type: generalDraft.sourceType,
            url: generalDraft.url.trim() || null,
            metadata: {
              general_research: true,
              classification_domain: generalDraft.classification,
              provenance: registration.provenance,
            },
            ...registration.fields,
            request_id: generalRequestIdRef.current,
            ...shelfBody,
          }),
        });
      } catch {
        // No answer: the source may have been saved. The same id goes again.
        setGeneralUnconfirmed(true);
        setGeneralMessage(SOURCE_REGISTRATION_WORDS.unconfirmed);
        return;
      }
      const payload = (await response.json().catch(() => ({}))) as {
        error?: string;
        code?: string;
        recovered?: boolean;
        existing_source?: { source_id?: unknown; title?: unknown } | null;
        source?: { source_id?: unknown; title?: unknown; source_type?: unknown } | null;
      };
      const heldTitle = payload.existing_source?.title;
      const heldId = payload.existing_source?.source_id;
      const publicationTaken = payload.code === 'SHADOW_LIBRARY_PUBLICATION_TAKEN';
      const takenBy = (payload.code === 'SHADOW_LIBRARY_SOURCE_URL_TAKEN' || publicationTaken) && typeof heldTitle === 'string'
        ? heldTitle
        : null;
      if (response.status === 409 && takenBy !== null) {
        // Another registration holds the URL or the paper; this request id
        // saved nothing (a retry of a saved one is answered as recovered
        // before either check).
        generalRequestIdRef.current = null;
        setGeneralUnconfirmed(false);
        const taken = publicationTaken
          ? SOURCE_REGISTRATION_WORDS.publicationTaken(takenBy)
          : SOURCE_REGISTRATION_WORDS.urlTaken(takenBy);
        setGeneralMessage(taken);
        // Under Answer a Gap the held source is offered as the choice.
        if (forRequirementId !== undefined && typeof heldId === 'string') {
          setHeldSource({ forId: forRequirementId, source_id: heldId, title: takenBy });
        }
        setGeneralMessage(await reread(taken, refreshCuratorSources, refreshGeneralSources));
        return;
      }
      if (response.status >= 500) {
        setGeneralUnconfirmed(true);
        setGeneralMessage(SOURCE_REGISTRATION_WORDS.unconfirmed);
        return;
      }
      if (!response.ok) {
        throw new Error(payload.error || `Registration failed (${response.status})`);
      }
      generalRequestIdRef.current = null;
      setGeneralUnconfirmed(false);
      setGeneralDraft({ title: '', sourceType: 'peer_reviewed', url: '', classification: '', doi: '', provider: '', filename: '' });
      setProvenanceDraft(EMPTY_PROVENANCE_DRAFT);
      const registered = payload.recovered === true
        ? SOURCE_REGISTRATION_WORDS.recovered
        : 'Source registered and classified. Evidence review still decides what becomes citable.';
      setGeneralMessage(registered);
      setGeneralMessage(await reread(registered, refreshCuratorSources, refreshGeneralSources));
      // Under Answer a Gap the new source becomes the one to link; the link
      // call (Submit source) stays the only thing that makes a submission.
      if (forRequirementId !== undefined && typeof payload.source?.source_id === 'string') {
        chooseGapSource(forRequirementId, {
          source_id: payload.source.source_id,
          title: typeof payload.source.title === 'string' ? payload.source.title : generalDraft.title.trim(),
          source_type: typeof payload.source.source_type === 'string' ? payload.source.source_type : generalDraft.sourceType,
        }, payload.recovered === true);
      }
    } catch (error) {
      setGeneralMessage(error instanceof Error ? error.message : 'Unable to register the source.');
    } finally {
      setGeneralBusy(false);
    }
  }

  async function handleReclassify(sourceId: string, classificationDomain: string) {
    setReclassifyingIds((current) => new Set(current).add(sourceId));
    sayCorrected(sourceId, '');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/shadow/library/sources`, {
        credentials: 'include',
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source_id: sourceId, classification_domain: classificationDomain, ...shelfBody }),
      });
      if (!response.ok) {
        const err = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `Reclassification failed (${response.status})`);
      }
      sayCorrected(sourceId, await reread('Classification corrected.', refreshGeneralSources));
    } catch (error) {
      sayCorrected(sourceId, error instanceof Error ? error.message : 'Unable to correct the classification.');
    } finally {
      setReclassifyingIds((current) => new Set([...current].filter((id) => id !== sourceId)));
    }
  }

  async function handleAnswerGap(requirementId: number) {
    if (!answerDraft.sourceId) {
      setAnswerMessage({ forId: requirementId, text: 'Pick the library source that answers this requirement.' });
      return;
    }
    setAnswerBusyIds((current) => new Set(current).add(requirementId));
    const form = answerFormRef.current;
    try {
      const provenance: Record<string, string> = {};
      if (answerDraft.doi.trim()) provenance.doi_or_pmid = answerDraft.doi.trim();
      if (answerDraft.provider.trim()) provenance.provider = answerDraft.provider.trim();

      const response = await fetch(`${apiBase()}/api/pilot/shadow/research-submissions`, {
        credentials: 'include',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          research_requirement_id: requirementId,
          source_id: answerDraft.sourceId,
          provenance,
          submission_note: answerDraft.note.trim(),
        }),
      });
      if (!response.ok) {
        const err = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `Submission failed (${response.status})`);
      }
      // Only the form it was sent from: the words in one opened since are somebody's, and not sent yet.
      if (answerFormRef.current === form) {
        setAnsweringId(null);
        setAnswerDraft({ sourceId: '', doi: '', provider: '', note: '' });
      }
      setAnswerMessage({ forId: requirementId, text: 'Source submitted. It answers nothing until evidence review says so.' });
      await refreshAnswerStates(requirements.map((item) => item.research_requirement_id));
      // A list already shown would otherwise miss the source just attached.
      if (submissionsFor[requirementId] !== undefined) await loadSubmissions(requirementId);
    } catch (error) {
      setAnswerMessage({ forId: requirementId, text: error instanceof Error ? error.message : 'Unable to submit the source.' });
    } finally {
      setAnswerBusyIds((current) => new Set([...current].filter((id) => id !== requirementId)));
    }
  }

  const counts = useMemo(() => {
    return {
      pending: items.filter((item) => item.review_state === 'pending_review').length,
      approved: items.filter((item) => item.review_state === 'approved').length,
      rejected: items.filter((item) => item.review_state === 'rejected').length,
      promoted: items.filter((item) => item.review_state === 'promoted').length,
    };
  }, [items]);

  async function handleCreateRequirement(event: React.SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();

    const sourceEntityId = requirementDraft.sourceEntityId.trim() || `manual-${Date.now()}`;

    try {
      const response = await fetch(`${apiBase()}/api/pilot/shadow/research-requirements`, {
        credentials: 'include',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source_event_name: requirementDraft.sourceEventName,
          source_entity_type: requirementDraft.sourceEntityType,
          source_entity_id: sourceEntityId,
          research_requirement: requirementDraft.researchRequirement,
          knowledge_gap: requirementDraft.knowledgeGap,
          source_status: 'observed',
          source_confidence_tier: 'SUFFICIENT_FOR_REVIEW',
          source_verification_state: 'unverified',
          metadata: { created_from: 'research_page' },
        }),
      });

      if (!response.ok) {
        throw new Error('Unable to create SHADOW research requirement.');
      }

      const payload = (await response.json()) as { research_requirement_id?: number };
      setRequirements((current) => [
        {
          research_requirement_id: payload.research_requirement_id ?? Date.now(),
          source_event_name: requirementDraft.sourceEventName,
          source_entity_type: requirementDraft.sourceEntityType,
          source_entity_id: sourceEntityId,
          research_requirement: requirementDraft.researchRequirement,
          knowledge_gap: requirementDraft.knowledgeGap,
          evidence_label: null,
          source_status: 'observed',
          source_confidence_tier: 'SUFFICIENT_FOR_REVIEW',
          source_verification_state: 'unverified',
          status: 'open',
          created_at: new Date().toISOString(),
        },
        ...current,
      ]);
      setRequirementDraft({
        sourceEventName: 'MANUAL_RESEARCH_NOTE',
        sourceEntityType: 'manual_note',
        sourceEntityId: '',
        researchRequirement: '',
        knowledgeGap: '',
      });
      setSubmitMessage('Research requirement saved.');
    } catch (error) {
      setSubmitMessage(error instanceof Error ? error.message : 'Unable to create SHADOW research requirement.');
    }
  }

  async function handleResolveRequirement(researchRequirementId: number, note: string, submissionId: string) {
    const trimmed = note.trim();
    if (!trimmed && !submissionId) return;
    setResolvingId(researchRequirementId);
    setClosingError(null);

    try {
      const response = await fetch(`${apiBase()}/api/pilot/shadow/research-requirements`, {
        credentials: 'include',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'resolve',
          research_requirement_id: researchRequirementId,
          ...(trimmed ? { closing_note: trimmed } : {}),
          ...(submissionId ? { closing_submission_id: submissionId } : {}),
          metadata: { resolved_from: 'research_page' },
        }),
      });

      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(payload.error || 'Unable to resolve SHADOW research requirement.');
      }

      setRequirements((current) =>
        current.map((requirement) =>
          requirement.research_requirement_id === researchRequirementId
            ? {
              ...requirement,
              status: 'resolved',
              metadata: { ...requirement.metadata, closing_note: trimmed || null, closing_submission_id: submissionId || null },
            }
            : requirement,
        ),
      );
      // Only this row's note field: another row may have been opened since.
      if (closingIdRef.current === researchRequirementId) {
        setClosingId(null);
        setClosingNote('');
        setClosingSubmissionId('');
        setResolvedCard({ id: researchRequirementId });
      }
      setSubmitMessage('Research requirement resolved.');
    } catch (error) {
      if (closingIdRef.current === researchRequirementId) {
        setClosingError(error instanceof Error ? error.message : 'Unable to resolve SHADOW research requirement.');
      }
    } finally {
      setResolvingId(null);
    }
  }

  // Every count on this page is a count of the projection, so it is withheld
  // as '--' until the read answered. They printed 0 while it was open and
  // again beside the failure alert (#991 class, Lane 14 batch 8 R1).
  const projectionAnswered = !projectionLoading && !errorMessage;
  const shownCount = (value: number) => (projectionAnswered ? String(value) : '--');

  // General Research is the curators' (the sources read answered and the role
  // curates); everyone else sees the other two tabs.
  const mayGeneralResearch = curatorSources !== null && mayCurateLibrary(session.role);
  const visibleTabs = RESEARCH_TABS.filter((item) => item.key !== 'general_research' || mayGeneralResearch);
  const shownTab: ResearchTab = tab === 'general_research' && !mayGeneralResearch ? 'needs_evidence' : tab;

  // The General Research form: one implementation, shown on the General Research
  // tab and, for curators, under Answer a Gap (#345 PR "F"; forRequirementId).
  const renderRegistrationForm = (forRequirementId?: number) => (
    <>
      <div {...hang('grid gap-[var(--s3)] md:grid-cols-2', `${s.fields} ${s.twos}`)}>
        <label className="field md:col-span-2">
          <span className="t-label">Title</span>
          <input className="input" value={generalDraft.title} disabled={generalUnconfirmed}
            onChange={(event) => setGeneralDraft((current) => ({ ...current, title: event.target.value }))} />
        </label>
        <label className="field">
          <span className="t-label">Source type</span>
          <select className="select" value={generalDraft.sourceType} disabled={generalUnconfirmed}
            onChange={(event) => setGeneralDraft((current) => ({ ...current, sourceType: event.target.value }))}>
            {GENERAL_SOURCE_TYPES.map((type) => (
              <option key={type} value={type}>{type.replaceAll('_', ' ')}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="t-label">Classification domain</span>
          <select aria-label="Classification domain" className="select" value={generalDraft.classification} disabled={generalUnconfirmed}
            onChange={(event) => setGeneralDraft((current) => ({ ...current, classification: event.target.value }))}>
            <option value="">Choose a domain…</option>
            {RESEARCH_CLASSIFICATION_DOMAINS.map((domain) => (
              <option key={domain.key} value={domain.key}>{domain.label}</option>
            ))}
          </select>
        </label>
        <label className="field md:col-span-2">
          <span className="t-label">URL (optional)</span>
          <input className="input" value={generalDraft.url} disabled={generalUnconfirmed}
            onChange={(event) => setGeneralDraft((current) => ({ ...current, url: event.target.value }))} />
        </label>
        <label className="field">
          <span className="t-label">DOI / PMID</span>
          <input className="input" value={generalDraft.doi} disabled={generalUnconfirmed}
            onChange={(event) => setGeneralDraft((current) => ({ ...current, doi: event.target.value }))} />
        </label>
        <label className="field">
          <span className="t-label">Provider</span>
          <input className="input" value={generalDraft.provider} disabled={generalUnconfirmed}
            onChange={(event) => setGeneralDraft((current) => ({ ...current, provider: event.target.value }))} />
        </label>
        <label className="field md:col-span-2">
          <span className="t-label">Original filename</span>
          <input className="input" value={generalDraft.filename} disabled={generalUnconfirmed}
            onChange={(event) => setGeneralDraft((current) => ({ ...current, filename: event.target.value }))} />
        </label>
        <ProvenanceFields
          draft={provenanceDraft}
          onChange={setProvenanceDraft}
          disabled={generalUnconfirmed}
          open={provenanceOpen}
          onOpenChange={setProvenanceOpen}
        />
      </div>
      <div {...hang('flex flex-wrap items-center gap-[var(--s4)]', s.press)}>
        <button type="button" className="btn" disabled={generalBusy} onClick={() => void handleRegisterGeneral(forRequirementId)}>
          {generalBusy ? 'Registering…' : 'Register general research'}
        </button>
        {generalUnconfirmed && !generalBusy ? (
          <button type="button" className="btn btn--ghost"
            onClick={() => {
              generalRequestIdRef.current = null;
              setGeneralUnconfirmed(false);
              setGeneralMessage('');
            }}>
            {SOURCE_REGISTRATION_WORDS.startOver}
          </button>
        ) : null}
        {generalMessage ? <p className="t-muted" role="status">{generalMessage}</p> : null}
        {forRequirementId !== undefined && heldSource?.forId === forRequirementId ? (
          <button type="button" className="btn btn--ghost"
            onClick={() => chooseGapSource(forRequirementId, { source_id: heldSource.source_id, title: heldSource.title, source_type: '' })}>
            {GAP_DOOR_WORDS.chooseHeld}
          </button>
        ) : null}
      </div>
    </>
  );

  const stats = [
    { label: 'Mode', value: 'Research Projection' },
    { label: 'Current Stage', value: 'Research Intake' },
    { label: 'Items', value: shownCount(items.length) },
    { label: 'Pending Review', value: shownCount(counts.pending) },
  ];

  return (
    /* Room--file: the research wall. Intake cards are paper records pinned to
       the cork; the requirement form is the leather-bound clipboard hung
       beside them. The room is declared ONCE, by the shell's own <main>, and
       this subtree must not restate .room--file: two rooms on one page is a
       real defect, not a duplicate class.

       allowedRoles is the client-side spelling of SHADOW_PROJECTION_READ_ROLES
       -- the set every read this page performs already authorizes
       (research-projection, research-requirements, research-submissions), and
       the set the requirement POST allows through ORGANIZATION_MEMBER_ROLES.
       It is deliberately not narrowed to the curator roles: the curator panels
       here already hide themselves when the sources probe is refused, so a
       coach or volunteer still has a working inbox. 'admin' covers
       organization_admin (mapPilotRoleToClubRole); 'board' is absent because
       ORGANIZATION_MEMBER_ROLES does not carry it and the APIs would refuse. */
    <RoleStandaloneView
      roleLabel="Research Inbox"
      routeLabel="/research"
      allowedRoles={['athlete', 'coach', 'parent', 'admin', 'platform_owner', 'staff', 'volunteer']}
      room="file"
      showShellHeader={false}
    >
      {/* ge-file: Golden Era Visual 010 scope. When that visual pass landed,
          this wrapper class was its ONLY change on this route -- the cabinet head, the japanned drawer banks,
          the bronze corner plates and label rails, the engraved index tabs, the
          sunk dossier wells and the riveted pull plates all live in scoped CSS
          under .ge-file in design-system/current/ppbf-golden-era.css. That pass
          left every control, heading, badge, form field, projection state and
          refusal on this page as it found them, and the room's own cork wall
          to its committed plate.

          That describes the visual pass, not the page since. Functional work
          has landed inside this wrapper afterwards (the Add Source Text panel,
          RINT-01, mounted at the foot of the curator block), so nothing here
          claims the route is functionally unchanged.

          It rides a wrapper rather than the page's own <main> because this
          route has no <main> of its own: RoleStandaloneView owns it and
          declares the file room on it (room="file" above), and the shell wraps
          68 pages, so reaching into it would leave the scope on every one of
          them. Same seam .ge-floorboard and .ge-locker use. The children below
          are deliberately NOT re-indented: a 400-line whitespace diff would
          have buried the fact that nothing else moved in that pass. */}
      <div className={newLook ? undefined : 'ge-file'}>
      <header {...hang('mat-leather--raised border-b border-[color:rgb(var(--brass-400-rgb)_/_.22)] px-[var(--s5)] py-[var(--s5)]', s.masthead)}>
        <div {...hang('mx-auto flex w-full max-w-[1200px] flex-wrap items-end justify-between gap-[var(--s4)]', s.top)}>
          <div>
            <p className="t-eyebrow">Research Intake</p>
            <h1 className="t-command mt-[var(--s2)]" style={newLook ? undefined : { fontSize: 'var(--t-xl)' }}>
              Research Inbox
            </h1>
            <p {...hang('t-body mt-[var(--s3)] max-w-[64ch]', s.lead)}>
              SHADOW research projection showing requirements, gaps, evidence labels, and review state.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-[var(--s3)]">
            <ShadowChatButton context="Research Intake" />
            <Link href="/research/chat" className="btn btn--ghost">
              Q&amp;A Research Chat
            </Link>
            {opensEvidence ? (
              <Link href="/evidence" className="btn btn--ghost">
                Evidence Review Queue
              </Link>
            ) : null}
            {/* The applicability verdicts are given there; same door and
                label as the building map's. */}
            {mayCurateLibrary(session.role) ? (
              <Link href="/research/review" className="btn btn--ghost">
                Submission Review
              </Link>
            ) : null}
          </div>
        </div>
      </header>

      <div {...hang('mx-auto w-full max-w-[1200px] space-y-[var(--s5)] p-[var(--s5)]', s.room)}>
        <DevelopmentPipelineBanner currentStage="research" />

        <section aria-label="Research intake status" className="flex flex-wrap gap-[var(--s3)]">
          {stats.map((item) => (
            <span key={item.label} className="plaque">
              {item.label.toUpperCase()}: {item.value.toUpperCase()}
            </span>
          ))}
        </section>

        {/* Above the tabs, as before them: a failed projection read is said
            whichever tab is open. */}
        {errorMessage ? (
          <section role="alert" {...hang('mat-leather rounded-[var(--r-md)] border-2 border-[color:var(--restricted)] p-[var(--s4)]', s.failed, true)}>
            <span className="badge badge--restricted">
              <i>▲</i>Projection Unavailable
            </span>
            <p {...hang('t-body mt-[var(--s3)]', '')}>{errorMessage}</p>
          </section>
        ) : null}

        <OnTheDesk drawn={newLook}>
        <div
          role="tablist"
          aria-label="Research workflows"
          {...hang('flex flex-wrap gap-[var(--s2)]', s.tabs)}
          onKeyDown={(event) => {
            const at = visibleTabs.findIndex((item) => item.key === shownTab);
            const target: Record<string, number> = {
              ArrowRight: (at + 1) % visibleTabs.length,
              ArrowLeft: (at + visibleTabs.length - 1) % visibleTabs.length,
              Home: 0,
              End: visibleTabs.length - 1,
            };
            if (!(event.key in target)) return;
            event.preventDefault();
            const next = visibleTabs[target[event.key]];
            setTab(next.key);
            document.getElementById(`research-tab-${next.key}`)?.focus();
          }}
        >
          {visibleTabs.map((item) => (
            <button
              key={item.key}
              id={`research-tab-${item.key}`}
              type="button"
              role="tab"
              aria-selected={shownTab === item.key}
              aria-controls={`research-panel-${item.key}`}
              tabIndex={shownTab === item.key ? 0 : -1}
              onClick={() => setTab(item.key)}
              className={shownTab === item.key ? 'btn' : 'btn btn--ghost'}
            >
              {item.label}
            </button>
          ))}
        </div>

        {/* Panels stay mounted and are hidden, so a half-typed draft in one
            survives a look at another. */}
        <div
          role="tabpanel"
          id="research-panel-intake"
          aria-labelledby="research-tab-intake"
          hidden={shownTab !== 'intake'}
          {...hang('space-y-[var(--s5)]', s.panel)}
        >
        {!errorMessage && projectionLoading ? (
          <section aria-busy="true" {...hang('mat-paper note-torn rounded-[var(--r-sm)] p-[var(--s5)]', s.slip, true)}>
            {/* .working pins --brass-300 (tuned for leather, ~1.2:1 on paper).
                --brass-800 is the rung .mat-paper already restates .t-eyebrow
                to for the same reason; the ◴ glyph is a ::before on this
                element, so the ink is set here rather than on a child. */}
            <span className="working" style={{ color: 'var(--brass-800)' }}>Loading research projection...</span>
          </section>
        ) : null}

        {!errorMessage && !projectionLoading && items.length === 0 ? (
          <section {...hang('mat-paper note-torn rounded-[var(--r-sm)] p-[var(--s5)]', s.slip, true)}>
            <p {...hang(PAPER_LABEL, s.kind)}>Empty State</p>
            <p {...hang('t-typed mt-[var(--s2)] text-[length:var(--t-sm)]', '')}>
              No SHADOW research projection items exist for this organization yet.
            </p>
          </section>
        ) : null}

        <section {...hang('mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]', s.part)}>
          <h2 {...heading}>
            Review State Summary
          </h2>
          <div {...hang('mt-[var(--s4)] grid gap-[var(--s3)] sm:grid-cols-2 xl:grid-cols-4', s.summary)}>
            {[
              { label: 'Pending', value: shownCount(counts.pending) },
              { label: 'Approved', value: shownCount(counts.approved) },
              { label: 'Rejected', value: shownCount(counts.rejected) },
              { label: 'Promoted', value: shownCount(counts.promoted) },
            ].map((entry) => (
              <article key={entry.label} {...hang('mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]', s.count, true)} {...(newLook ? { 'data-own': true } : {})}>
                <p {...hang('t-label', '')}>{entry.label}</p>
                <p {...hang('t-data t-data--lg mt-[var(--s2)]', 't-data')}>{entry.value}</p>
              </article>
            ))}
          </div>
        </section>

        <section {...hang('space-y-[var(--s4)]', s.part)}>
          <h2 {...heading}>
            <span className="text-[color:var(--hide-900)]">Research Intake Cards</span>
          </h2>
          <div {...hang('grid gap-[var(--s4)] lg:grid-cols-2', s.cards)}>
            {items.map((item) => {
              const badge = REVIEW_STATE_BADGES[item.review_state];
              return (
                <article key={item.event_id} {...hang('relative mat-paper rounded-[var(--r-sm)] p-[var(--s5)]', s.punched, true)}>
                  {newLook ? null : <span className="pin pin--brass" aria-hidden="true" />}
                  <div {...hang('flex flex-wrap items-start justify-between gap-[var(--s3)]', s.about)}>
                    <p {...hang('t-typed text-[length:var(--t-md)] font-bold', s.event)}>{item.source_event_name}</p>
                    <span className={badge.className}>
                      <i>{badge.glyph}</i>
                      {badge.label}
                    </span>
                  </div>
                  <dl {...hang('mt-[var(--s4)] grid gap-x-[var(--s4)] gap-y-[var(--s3)] sm:grid-cols-2', s.facts)}>
                    <div>
                      <dt {...hang(PAPER_LABEL, '')}>Requirement</dt>
                      <dd {...hang('t-typed mt-[var(--s1)] text-[length:var(--t-sm)]', '')}>{item.requirement || 'Not provided'}</dd>
                    </div>
                    <div>
                      <dt {...hang(PAPER_LABEL, '')}>Knowledge Gap</dt>
                      <dd {...hang('t-typed mt-[var(--s1)] text-[length:var(--t-sm)]', '')}>{item.knowledge_gap || 'Not provided'}</dd>
                    </div>
                    <div>
                      <dt {...hang(PAPER_LABEL, '')}>Evidence Label</dt>
                      <dd {...hang('t-typed mt-[var(--s1)] text-[length:var(--t-sm)]', '')}>{item.evidence_label || 'Not provided'}</dd>
                    </div>
                    <div>
                      <dt {...hang(PAPER_LABEL, '')}>Source Status</dt>
                      <dd {...hang('t-typed mt-[var(--s1)] text-[length:var(--t-sm)]', '')}>{item.source_status}</dd>
                    </div>
                  </dl>
                  <div {...hang('mt-[var(--s4)] flex flex-wrap items-center justify-between gap-[var(--s3)] border-t border-[color:rgba(51,41,27,.26)] pt-[var(--s4)]', s.next)}>
                    <p {...hang(PAPER_LABEL, '')}>Next: Evidence Review</p>
                    {opensEvidence ? (
                      <Link href="/evidence" className="btn">
                        Evidence Review Queue
                      </Link>
                    ) : null}
                  </div>
                </article>
              );
            })}
          </div>
        </section>

        </div>

        <div
          role="tabpanel"
          id="research-panel-needs_evidence"
          aria-labelledby="research-tab-needs_evidence"
          hidden={shownTab !== 'needs_evidence'}
          {...hang('space-y-[var(--s5)]', s.panel)}
        >
        <section {...hang('mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)] space-y-[var(--s4)]', s.part)}>
          <h2 {...heading}>
            Operational Research Requirements
          </h2>
          {mayFileRequirement(session.role) && (
            <form onSubmit={handleCreateRequirement} {...hang('space-y-[var(--s4)]', `${s.pad} ${s.fields}`, true)}>
              <div {...hang('grid gap-[var(--s4)] md:grid-cols-2', `${s.fields} ${s.twos}`)}>
                <label className="field">
                  <span className="t-label">Source event name</span>
                  <input
                    value={requirementDraft.sourceEventName}
                    onChange={(event) => setRequirementDraft((current) => ({ ...current, sourceEventName: event.target.value }))}
                    className="input"
                    placeholder="Source event name"
                  />
                </label>
                <label className="field">
                  <span className="t-label">Source entity type</span>
                  <input
                    value={requirementDraft.sourceEntityType}
                    onChange={(event) => setRequirementDraft((current) => ({ ...current, sourceEntityType: event.target.value }))}
                    className="input"
                    placeholder="Source entity type"
                  />
                </label>
              </div>
              <label className="field">
                <span className="t-label">Source entity id</span>
                <input
                  value={requirementDraft.sourceEntityId}
                  onChange={(event) => setRequirementDraft((current) => ({ ...current, sourceEntityId: event.target.value }))}
                  className="input"
                  placeholder="Source entity id"
                />
              </label>
              <label className="field">
                <span className="t-label">Research requirement</span>
                <textarea
                  value={requirementDraft.researchRequirement}
                  onChange={(event) => setRequirementDraft((current) => ({ ...current, researchRequirement: event.target.value }))}
                  className={newLook ? 'textarea' : 'textarea h-[89px]'}
                  placeholder="Research requirement"
                />
              </label>
              <label className="field">
                <span className="t-label">Knowledge gap</span>
                <textarea
                  value={requirementDraft.knowledgeGap}
                  onChange={(event) => setRequirementDraft((current) => ({ ...current, knowledgeGap: event.target.value }))}
                  className={newLook ? 'textarea' : 'textarea h-[55px]'}
                  placeholder="Knowledge gap"
                />
              </label>
              <div {...hang('flex flex-wrap items-center gap-[var(--s4)]', s.press)}>
                <button type="submit" className="btn">
                  Save Requirement
                </button>
                <p className="t-muted" role="status">
                  {submitMessage || 'Persist a requirement from evidence or a manual note.'}
                </p>
              </div>
            </form>
          )}
          <div {...hang('space-y-[var(--s3)]', s.queries)}>
            {/* Down until the questions were read, as on /research/review. */}
            {newLook && requirementsRead !== 'ok' ? <div className={s.rolltop} aria-hidden="true" /> : null}
            {/* Lane BT, BOA-17: the list said nothing when empty. Worded like this
                page's submitted-sources lines ("No sources submitted yet." / "The
                submitted sources could not be read."); a failed read is not "none".
                The route scopes the list to the reader (rows they filed, rows about
                athletes they reach), so an empty list says nothing about the gym:
                "to show", never "none filed". */}
            {requirementsRead === 'ok' && requirements.length === 0 ? (
              <p {...hang('t-muted', s.slip, true)}>No research requirements to show.</p>
            ) : null}
            {requirementsRead === 'unread' ? (
              <p {...hang('t-muted', s.failed, true)} role="status">The research requirements could not be read.</p>
            ) : null}
            {requirements.map((requirement) => (
              <article
                key={requirement.research_requirement_id}
                {...(newLook ? { id: `research-requirement-${requirement.research_requirement_id}`, tabIndex: -1 } : {})}
                {...hang('mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]', s.query, true)}
              >
                <div {...hang('flex flex-wrap items-center justify-between gap-[var(--s3)]', s.about)}>
                  {/* A question a coach filed from an unanswered SHADOW reply (#1466)
                      is named in words; every other source keeps its event name. */}
                  <p {...hang('t-body font-bold text-[color:var(--bone-100)]', s.event)}>
                    {requirement.source_event_name === 'shadow_unanswered_question' ? 'Asked in SHADOW' : requirement.source_event_name}
                  </p>
                  {requirement.status === 'open' ? (
                    <span className="badge badge--monitor">
                      <i>◉</i>Open
                    </span>
                  ) : (
                    <span className="badge badge--cleared">
                      <i>✓</i>Resolved
                    </span>
                  )}
                </div>
                <p {...hang('t-body mt-[var(--s3)]', s.title)}>{requirement.research_requirement}</p>
                <p {...hang('t-muted mt-[var(--s2)]', s.line)}>Gap: {requirement.knowledge_gap}</p>
                {/* Law 4: sourcing facts a reviewer checks against are records -- mono voice. */}
                <p {...hang('t-data mt-[var(--s2)] text-[color:var(--bone-300)]', `t-data ${s.line}`)}>
                  Source: {requirement.source_status} | Confidence: {requirement.source_confidence_tier} | Verification: {requirement.source_verification_state}
                </p>
                {/* #345: created date, context and evidence label -- never an athlete's or account's id. */}
                {(() => {
                  const record = requirementRecordLine(requirement);
                  return record ? <p {...hang('t-data mt-[var(--s2)] text-[color:var(--bone-300)]', `t-data ${s.line}`)}>{record}</p> : null;
                })()}
                {requirement.status === 'open' && answerStates[String(requirement.research_requirement_id)] ? (
                  (() => {
                    const ladder = ANSWER_STATE_BADGES[answerStates[String(requirement.research_requirement_id)]];
                    return (
                      <p className="mt-[var(--s3)]">
                        <span className={ladder.className}><i aria-hidden="true">{ladder.glyph}</i>{ladder.label}</span>
                      </p>
                    );
                  })()
                ) : null}
                {requirement.status === 'resolved' && typeof requirement.metadata?.closing_note === 'string' && requirement.metadata.closing_note ? (
                  <p {...hang('t-body mt-[var(--s3)]', s.wrote)}>Closing note: {requirement.metadata.closing_note}</p>
                ) : null}
                {requirement.status === 'resolved' && typeof requirement.metadata?.closing_submission_id === 'string' && requirement.metadata.closing_submission_id ? (
                  (() => {
                    const loaded = submissionsFor[requirement.research_requirement_id];
                    const closing = Array.isArray(loaded)
                      ? loaded.find((submission) => submission.submission_id === requirement.metadata?.closing_submission_id)
                      : undefined;
                    return (
                      <p {...hang('t-body mt-[var(--s3)]', s.wrote)}>
                        {closing ? `Answered by: ${sourceTitle(closing.source_id)}` : 'Closed with a submission reviewed Responsive.'}
                      </p>
                    );
                  })()
                ) : null}
                {mayOfferResolve(session.role) ? (
                  <div {...hang('mt-[var(--s3)] space-y-[var(--s2)]', s.below)}>
                    <button
                      type="button"
                      className="btn btn--ghost"
                      aria-expanded={Boolean(submissionsShownFor[requirement.research_requirement_id])}
                      onClick={() => {
                        const id = requirement.research_requirement_id;
                        const show = !submissionsShownFor[id];
                        setSubmissionsShownFor((current) => ({ ...current, [id]: show }));
                        if (show) void loadSubmissions(id);
                      }}
                    >
                      {submissionsShownFor[requirement.research_requirement_id] ? 'Hide submitted sources' : 'Submitted sources'}
                    </button>
                    {submissionsShownFor[requirement.research_requirement_id] ? (
                      (() => {
                        const loaded = submissionsFor[requirement.research_requirement_id];
                        if (loaded === undefined) return <p className="t-muted" role="status">Loading…</p>;
                        if (loaded === 'unread') return <p className="t-muted" role="status">The submitted sources could not be read.</p>;
                        if (loaded.length === 0) return <p className="t-muted">No sources submitted yet.</p>;
                        return (
                          <ul aria-label="Submitted sources" {...hang('space-y-[var(--s1)]', s.sentin)}>
                            {loaded.map((submission) => (
                              <li key={submission.submission_id} className="t-body">
                                {sourceTitle(submission.source_id)} — {APPLICABILITY_LABEL[submission.applicability_state]}
                                {submission.review_note ? ` (${submission.review_note})` : ''}
                                {sourceEvidenceReview(submission.source_id)}
                              </li>
                            ))}
                          </ul>
                        );
                      })()
                    ) : null}
                  </div>
                ) : null}
                {requirement.status === 'open' && mayOfferResolve(session.role) ? (
                  closingId === requirement.research_requirement_id ? (
                    <div {...hang('mt-[var(--s4)] space-y-[var(--s2)]', `${s.inner} ${s.fields}`)}>
                      {(() => {
                        const loaded = submissionsFor[requirement.research_requirement_id];
                        const responsive = Array.isArray(loaded)
                          ? loaded.filter((submission) => submission.applicability_state === 'responsive')
                          : [];
                        if (responsive.length === 0) return null;
                        return (
                          <fieldset className="space-y-[var(--s1)]">
                            <legend className="t-label">Close with a submission reviewed Responsive</legend>
                            {[{ submission_id: '', label: 'None' }, ...responsive.map((submission) => ({
                              submission_id: submission.submission_id,
                              label: sourceTitle(submission.source_id),
                            }))].map((option) => (
                              <label key={option.submission_id || 'none'} className="t-body flex items-center gap-[var(--s2)]">
                                <input
                                  type="radio"
                                  name={`closing-submission-${requirement.research_requirement_id}`}
                                  value={option.submission_id}
                                  checked={closingSubmissionId === option.submission_id}
                                  onChange={() => setClosingSubmissionId(option.submission_id)}
                                />
                                {option.label}
                              </label>
                            ))}
                          </fieldset>
                        );
                      })()}
                      <label className="t-label block" htmlFor={`closing-note-${requirement.research_requirement_id}`}>
                        Closing note
                      </label>
                      <textarea
                        id={`closing-note-${requirement.research_requirement_id}`}
                        className="textarea w-full"
                        rows={2}
                        maxLength={2000}
                        value={closingNote}
                        onChange={(event) => setClosingNote(event.target.value)}
                      />
                      {closingError ? <p className="t-body text-[color:var(--restricted)]" role="alert">{closingError}</p> : null}
                      <div className="flex flex-wrap gap-[var(--s2)]">
                        <button
                          type="button"
                          onClick={() => void handleResolveRequirement(requirement.research_requirement_id, closingNote, closingSubmissionId)}
                          disabled={(!closingNote.trim() && !closingSubmissionId) || resolvingId === requirement.research_requirement_id}
                          className="btn disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {resolvingId === requirement.research_requirement_id ? 'Resolving...' : 'Resolve'}
                        </button>
                        <button
                          type="button"
                          className="btn btn--ghost"
                          onClick={() => {
                            setClosingId(null);
                            setClosingNote('');
                            setClosingSubmissionId('');
                            setClosingError(null);
                          }}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setClosingId(requirement.research_requirement_id);
                        setClosingNote('');
                        setClosingSubmissionId('');
                        setClosingError(null);
                        // The Responsive submissions it may close on.
                        void loadSubmissions(requirement.research_requirement_id);
                      }}
                      disabled={resolvingId !== null}
                      className="btn btn--ghost mt-[var(--s4)] disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      Mark Resolved
                    </button>
                  )
                ) : null}
                {/* Not for the platform owner: requirements are the gym's, and a
                    gym-shelf submission from it is refused (D3). */}
                {/* A curator whose shelf is still empty is offered the panel too: registering the
                    first source is what the door below is for (#345 PR "F"). */}
                {requirement.status === 'open' && !onPlatformShelf && curatorSources && (curatorSources.length > 0 || mayGeneralResearch) ? (
                  <div className="mt-[var(--s3)]">
                    {answeringId === requirement.research_requirement_id ? (
                      <div {...hang('mat-paper rounded-[var(--r-sm)] p-[var(--s4)] space-y-[var(--s3)]', `${s.inner} ${s.fields}`)}>
                        <p {...hang(PAPER_LABEL, s.kind)}>Answer this gap — submission is not an answer until review says so</p>
                        <LibrarySourcePicker
                          sources={curatorSources}
                          value={answerDraft.sourceId}
                          onChange={(sourceId) => setAnswerDraft((current) => ({ ...current, sourceId }))}
                          label="Library source"
                          placeholder="Choose a registered source…"
                          truncated={curatorSourcesTruncated}
                          showType
                          labelClassName={newLook ? s.kind : PAPER_LABEL}
                        />
                        {/* Curators only (the General Research tab's own gate): a coach attaches. */}
                        {mayGeneralResearch ? (
                          <div className="flex flex-wrap items-center gap-[var(--s3)]">
                            <button type="button" className="btn btn--ghost"
                              aria-expanded={gapDoor?.forId === requirement.research_requirement_id && gapDoor.kind === 'register'}
                              onClick={() => toggleGapDoor(requirement.research_requirement_id, 'register')}>
                              {GAP_DOOR_WORDS.register}
                            </button>
                            {answerDraft.sourceId ? (
                              <button type="button" className="btn btn--ghost"
                                aria-expanded={gapDoor?.forId === requirement.research_requirement_id && gapDoor.kind === 'file'}
                                onClick={() => toggleGapDoor(requirement.research_requirement_id, 'file')}>
                                {GAP_DOOR_WORDS.filePdf}
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                        <div {...hang('grid gap-[var(--s3)] md:grid-cols-2', `${s.fields} ${s.twos}`)}>
                          <label className="field">
                            <span {...hang(PAPER_LABEL, s.kind)}>DOI / PMID</span>
                            <input className="input" value={answerDraft.doi}
                              onChange={(event) => setAnswerDraft((current) => ({ ...current, doi: event.target.value }))} />
                          </label>
                          <label className="field">
                            <span {...hang(PAPER_LABEL, s.kind)}>Provider (e.g. Penn State Library)</span>
                            <input className="input" value={answerDraft.provider}
                              onChange={(event) => setAnswerDraft((current) => ({ ...current, provider: event.target.value }))} />
                          </label>
                        </div>
                        <label className="field">
                          <span {...hang(PAPER_LABEL, s.kind)}>Why this source answers it</span>
                          <textarea className={newLook ? 'textarea' : 'textarea h-[55px]'} value={answerDraft.note}
                            onChange={(event) => setAnswerDraft((current) => ({ ...current, note: event.target.value }))} />
                        </label>
                        <div className="flex flex-wrap items-center gap-[var(--s3)]">
                          <button type="button" className="btn" disabled={answerBusyIds.has(requirement.research_requirement_id)}
                            onClick={() => void handleAnswerGap(requirement.research_requirement_id)}>
                            {answerBusyIds.has(requirement.research_requirement_id) ? 'Submitting…' : 'Submit source'}
                          </button>
                          <button type="button" className="btn btn--ghost"
                            onClick={() => { setAnsweringId(null); setAnswerMessage(null); }}>
                            Cancel
                          </button>
                          {answerMessage && answerMessage.forId === requirement.research_requirement_id
                            ? <p className="t-typed text-[length:var(--t-xs)]" role="status">{answerMessage.text}</p> : null}
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-[var(--s3)]">
                        <button type="button" className="btn btn--ghost"
                          onClick={() => {
                            setAnsweringId(requirement.research_requirement_id);
                            setAnswerDraft({ sourceId: '', doi: '', provider: '', note: '' });
                            setAnswerMessage(null);
                          }}>
                          Answer this gap
                        </button>
                        {answerMessage && answerMessage.forId === requirement.research_requirement_id
                          ? <p className="t-muted" role="status">{answerMessage.text}</p> : null}
                      </div>
                    )}
                    {gapDoor?.forId === requirement.research_requirement_id && gapDoor.kind === 'register' ? (
                      <section aria-label={GAP_DOOR_WORDS.register}
                        {...hang('mat-leather rounded-[var(--r-md)] p-[var(--s4)] mt-[var(--s3)] space-y-[var(--s3)]', `${s.inner} ${s.fields}`)}>
                        <p {...hang('t-body text-[color:var(--bone-300)]', s.line)}>{GAP_DOOR_WORDS.registerHelp}</p>
                        {renderRegistrationForm(requirement.research_requirement_id)}
                      </section>
                    ) : null}
                    {gapDoor?.forId === requirement.research_requirement_id && gapDoor.kind === 'file' && answerDraft.sourceId ? (
                      <div {...hang('mt-[var(--s3)]', s.textin)}>
                        <LibraryTextIntakePanel
                          sources={curatorSources}
                          truncated={curatorSourcesTruncated}
                          initialSourceId={answerDraft.sourceId}
                          onSaved={() => void refreshCuratorSources()}
                        />
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </article>
            ))}
          </div>
          {requirementsCursor !== null ? (
            <button
              type="button"
              onClick={() => void handleLoadMoreRequirements()}
              disabled={requirementsLoadingMore}
              className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
            >
              {requirementsLoadingMore ? 'Loading…' : 'Load more requirements'}
            </button>
          ) : null}
        </section>
        </div>

        {mayGeneralResearch ? (
        <div
          role="tabpanel"
          id="research-panel-general_research"
          aria-labelledby="research-tab-general_research"
          hidden={shownTab !== 'general_research'}
          {...hang('space-y-[var(--s5)]', s.panel)}
        >
        {curatorSources !== null && mayCurateLibrary(session.role) ? (
          <section {...hang('mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)] space-y-[var(--s4)]', `${s.pad} ${s.fields}`, true)}>
            <h2 {...heading}>
              General Research Intake
            </h2>
            {onPlatformShelf ? (
              <div className="space-y-[var(--s2)]">
                <span className="plaque">{PLATFORM_SHELF_LABEL.toUpperCase()}</span>
                <p {...hang('t-body', s.line)}>{SHELF_WORDS.platformNotice}</p>
              </div>
            ) : null}
            <p {...hang('t-body text-[color:var(--bone-300)]', s.line)}>
              Register useful research nobody asked for yet. Classification is a filing label you pick and can
              correct — it changes no gate, no tier, no review state. A general source becomes linkable to a
              requirement later through Answer a Gap, and citable only through evidence review.
            </p>
            {renderRegistrationForm()}

            {generalSources.length > 0 ? (
              <div {...hang('space-y-[var(--s3)]', s.queries)}>
                <h3 {...hang('t-label', s.kind)}>Registered general research</h3>
                {generalSources.map((source) => (
                  <article key={source.source_id} {...hang('mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]', s.inner)}>
                    <div {...hang('flex flex-wrap items-center justify-between gap-[var(--s3)]', s.about)}>
                      <p {...hang('t-body font-bold text-[color:var(--bone-100)]', s.title)}>{source.title}</p>
                      <span className="badge badge--filed"><i aria-hidden="true">◌</i>
                        {researchClassificationLabel(source.metadata?.classification_domain ?? '')}
                      </span>
                    </div>
                    {savedProvenanceLines(source).map((line) => (
                      <p key={line.label} {...hang('t-muted mt-[var(--s1)]', s.line)}>{`${line.label}: ${line.value}`}</p>
                    ))}
                    <label className="field mt-[var(--s3)]">
                      <span className="t-label">Correct classification</span>
                      <select
                        aria-label={`Correct classification for ${source.title}`}
                        className="select"
                        value={source.metadata?.classification_domain ?? ''}
                        disabled={reclassifyingIds.has(source.source_id)}
                        onChange={(event) => {
                          if (event.target.value) void handleReclassify(source.source_id, event.target.value);
                        }}
                      >
                        <option value="">Choose a domain…</option>
                        {RESEARCH_CLASSIFICATION_DOMAINS.map((domain) => (
                          <option key={domain.key} value={domain.key}>{domain.label}</option>
                        ))}
                      </select>
                    </label>
                    {/* Always there, so that what is put in it is announced. */}
                    {newLook ? <p role="status" className={s.corrected}>{corrections[source.source_id] ?? ''}</p> : null}
                  </article>
                ))}
              </div>
            ) : null}
          </section>
        ) : null}
        {curatorSources !== null && mayCurateLibrary(session.role) ? (
          <OnASheet drawn={newLook}>
          <LibraryTextIntakePanel
            sources={curatorSources}
            shelf={onPlatformShelf ? 'platform' : 'gym'}
            truncated={curatorSourcesTruncated}
            onSaved={() => void refreshCuratorSources()}
          />
          </OnASheet>
        ) : null}
        </div>
        ) : null}
        </OnTheDesk>
      </div>
      </div>
    </RoleStandaloneView>
  );
}
