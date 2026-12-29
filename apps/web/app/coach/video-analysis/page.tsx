'use client';

import { useEffect, useRef, useState } from 'react';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import { isOrganizationAdminSessionRole, usePilotSession } from '@/components/usePilotSession';
import { apiBase } from '@/lib/apiBase';
import { fetchCoachVideoPage, readCoachVideosThrough } from '@/lib/coachVideoList';
import { formatGymStamp } from '@/src/lib/gymTime';
import OperationsLink from '@/components/OperationsLink';
import ClipTagsPanel from '@/components/ClipTagsPanel';
import TaggedClipsList from '@/components/TaggedClipsList';
import BackHome from '@/components/BackHome';
import ClusterNav from '@/components/ClusterNav';
import PoseDraftMake, { type MakeOutcome } from '@/components/PoseDraftMake';
import PoseDraftReader, { type PoseDraftList, type PoseDraftRow } from '@/components/PoseDraftReader';
import { useRoomLook } from '@/components/look/roomLook';
import { beginOlderRead, endOlderRead, findAddedRow, useFocusAfterOlder, type OlderGuard } from '@/src/lib/showOlderFocus';

import s from './BackRoom.module.css';

interface VideoSession {
  video_session_id: string;
  title: string;
  notes: string;
  file_name: string;
  file_size_bytes: number;
  mime_type: string;
  status: string;
  athlete_id: string | null;
  uploaded_by_account_id: string;
  created_at: string;
}

// The roster read behind every athlete picker on this page. Mirrors the shape
// app/api/pilot/athletes/list returns, trimmed to the two columns a picker and
// a display label need.
interface AthleteOption {
  athlete_id: string;
  full_name: string;
}

interface ShadowObservationItem {
  id: string;
  source: 'event' | 'telemetry';
  label: string;
  entity_type: string | null;
  entity_id: string | null;
  review_state: 'pending_review' | 'approved' | 'rejected' | 'promoted' | 'unknown';
  created_at: string;
}

// Mirrors VideoAnalysisResponse in app/api/pilot/shadow/video-analysis/route.ts.
type FilmStudyJobStatus = 'requesting' | 'queued' | 'processing' | 'completed' | 'failed' | 'unavailable';

interface FilmStudyJobState {
  status: FilmStudyJobStatus;
  jobId?: string;
  message: string;
}

// Mirrors FilmStudyProposalRow in src/server/pilot/shadowFilmStudyProposals.ts,
// trimmed to what this page renders.
interface FilmStudyProposal {
  proposal_id: string;
  athlete_id: string;
  video_session_id: string;
  // 'coach_reported' is an observation a coach entered because the model never
  // proposed it. Those rows carry no inference run, so the two model columns
  // below are null on them rather than filled with a stand-in.
  origin: 'model_proposed' | 'coach_reported';
  observation_text: string;
  model_deployment: string | null;
  frames_analyzed: number | null;
  review_state: 'pending_review' | 'accepted' | 'rejected' | 'corrected';
  // The newest correction pass, or null before the first one. 'corrected' is a
  // working state rather than an exit -- the proposal stays in the queue and
  // can be reworked until it reads right, then accepted.
  corrected_observation_text: string | null;
  created_at: string;
  // Compliance filings already made from this proposal, oldest first
  // (VIDSTATE-1, 14E-F5), so a reload still shows it as escalated.
  escalations?: ProposalEscalation[];
}

interface ProposalEscalation {
  rule_name: string | null;
  // null only on this page, for a filing the server says already exists
  // (409) until the queue re-read brings its stored severity.
  severity: string | null;
}

// Mirrors ComplianceRule in src/server/pilot/compliance.ts (the rows
// GET /api/pilot/compliance/rules returns), trimmed to what the escalation
// picker needs. Declared here, not imported, for the same reason as the
// validation report below: that module imports ./db.
interface ComplianceRuleOption {
  rule_id: string;
  rule_name: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
}

const COMPLIANCE_RULES_LOAD_ERROR =
  "Could not load this gym's compliance rules, so Escalate to Compliance is unavailable right now.";

/**
 * The shape GET /api/pilot/shadow/film-study/validation returns.
 *
 * Declared here rather than imported from filmStudyValidation.ts, matching the
 * other interfaces on this page: that module imports ./db, and importing it as
 * a VALUE from a 'use client' component would pull the Postgres driver into
 * the browser bundle.
 *
 * `acceptRate` is null on purpose whenever the sample is below
 * `minimumReviewed` -- the server withholds it rather than computing a
 * percentage from a handful of reviews, and the UI must render that absence as
 * an absence.
 *
 * `acceptRateDisplay` is the percentage already formatted by the server, and
 * this page renders it verbatim. It is NOT `Math.round(acceptRate * 100)`:
 * that formula turns 199-of-200 into "100%" and 1-of-300 into "0%", both of
 * which claim more than the counts support. Re-deriving the percentage here
 * would reintroduce exactly that bug on the one surface a coach actually
 * reads, so the rule lives server-side in formatAcceptRatePercent() and this
 * component does no arithmetic on it.
 */
interface FilmStudyDeploymentAcceptance {
  modelDeployment: string;
  status: 'available' | 'insufficient_data';
  reviewedCount: number;
  acceptedCount: number;
  rejectedCount: number;
  pendingCount: number;
  acceptRate: number | null;
  acceptRateDisplay: string | null;
  meanFramesAnalyzed: number | null;
}

interface FilmStudyValidationReport {
  organizationId: string;
  minimumReviewed: number;
  overall: {
    status: 'available' | 'insufficient_data';
    reviewedCount: number;
    acceptedCount: number;
    rejectedCount: number;
    pendingCount: number;
    acceptRate: number | null;
    acceptRateDisplay: string | null;
  };
  byDeployment: FilmStudyDeploymentAcceptance[];
}

// Film Study jobs are enqueued but nothing here forces the SHADOW worker to be
// running (the route enqueues unconditionally -- see PR discussion on
// PPBF_SHADOW_WORKER_ENABLED). A job that outlasts the fast and slow phases
// (about 6 minutes) is still read, once a minute, for as long as the page is
// open, so the result reaches the coach and Film Study is never left disabled
// after the job is done. A closed page cannot read; the job id is kept in
// browser storage (ids only) so a reopened page picks the watch up again.
const FILM_STUDY_POLL_FAST_MS = 3_000;
const FILM_STUDY_POLL_FAST_ATTEMPTS = 20; // ~1 minute
const FILM_STUDY_POLL_SLOW_MS = 15_000;
const FILM_STUDY_POLL_SLOW_ATTEMPTS = 20; // ~5 more minutes
const FILM_STUDY_POLL_IDLE_MS = 60_000; // after the slow phase, for as long as the page is open
const FILM_STUDY_STILL_PROCESSING_MESSAGE =
  'Still processing. This page keeps checking and will show the result here when it lands. '
  + 'If this never resolves, background jobs may not be enabled for this environment.';
const FILM_STUDY_RESUMED_MESSAGE = 'Checking on this video\'s Film Study job...';

// Job ids only, keyed by video session id: no title, athlete or account value.
const FILM_STUDY_JOB_STORAGE_KEY = 'ppbf.filmStudyJobs.v1';

function readSavedFilmStudyJobs(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(FILM_STUDY_JOB_STORAGE_KEY) ?? '{}');
    const saved: Record<string, string> = {};
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [videoSessionId, jobId] of Object.entries(parsed)) {
        if (typeof jobId === 'string') saved[videoSessionId] = jobId;
      }
    }
    return saved;
  } catch {
    return {};
  }
}

// jobId null removes the entry. Storage that refuses (private mode, quota) is
// not an error here: the page then behaves as it did without storage.
function saveFilmStudyJob(videoSessionId: string, jobId: string | null): void {
  try {
    const saved = readSavedFilmStudyJobs();
    if (jobId) saved[videoSessionId] = jobId;
    else delete saved[videoSessionId];
    window.localStorage.setItem(FILM_STUDY_JOB_STORAGE_KEY, JSON.stringify(saved));
  } catch {
    // ignored, see above
  }
}

/*
 * WHY A FILM STUDY REQUEST WAS REFUSED FOR CONSENT, by its code: the request
 * route's 409 `code`, or the failed job's `reason` when consent changed after
 * queueing. Wording approved by Jason (AskUserQuestion 2026-10-05,
 * overwatch-relayed), including that it does not name the athlete: the coach
 * can see who is tagged, and naming them would tell the coach about another
 * family's decision.
 */
const FILM_STUDY_CONSENT_WITHDRAWN =
  'Film Study refused: a guardian has withdrawn media consent for an athlete in this video.';
const FILM_STUDY_CONSENT_PHOTO_ONLY =
  'Film Study refused: guardian consent for an athlete in this video covers photos only, not video.';
const FILM_STUDY_CONSENT_OTHER =
  'Film Study refused: guardian media consent for an athlete in this video is missing or could not be read.';
// An athlete 18 or older decides for themselves (OD-2026-10-08-015), so their
// own refusal is not called a guardian's. Same pattern as the lines above,
// athlete not named (Overwatch, applying the 2026-10-05 approved pattern).
const FILM_STUDY_CONSENT_ADULT_WITHDRAWN =
  'Film Study refused: an athlete in this video, who is 18 or older, has withdrawn their own media consent.';
const FILM_STUDY_CONSENT_ADULT_PHOTO_ONLY =
  'Film Study refused: an athlete in this video, who is 18 or older, consented to photos only, not video.';
const FILM_STUDY_CONSENT_ADULT_UNREADABLE =
  'Film Study refused: the media consent of an athlete in this video could not be read.';
const FILM_STUDY_CONSENT_MESSAGES: Record<string, string> = {
  GUARDIAN_CONSENT_WITHDRAWN: FILM_STUDY_CONSENT_WITHDRAWN,
  SHADOW_FILM_CONSENT_WITHDRAWN: FILM_STUDY_CONSENT_WITHDRAWN,
  GUARDIAN_CONSENT_EXCLUDES_VIDEO: FILM_STUDY_CONSENT_PHOTO_ONLY,
  SHADOW_FILM_CONSENT_EXCLUDES_VIDEO: FILM_STUDY_CONSENT_PHOTO_ONLY,
  GUARDIAN_CONSENT_UNREADABLE: FILM_STUDY_CONSENT_OTHER,
  GUARDIAN_CONSENT_MISSING: FILM_STUDY_CONSENT_OTHER,
  SHADOW_FILM_CONSENT_BLOCKED: FILM_STUDY_CONSENT_OTHER,
  ADULT_OWN_CONSENT_WITHDRAWN: FILM_STUDY_CONSENT_ADULT_WITHDRAWN,
  SHADOW_FILM_CONSENT_ADULT_WITHDRAWN: FILM_STUDY_CONSENT_ADULT_WITHDRAWN,
  ADULT_OWN_CONSENT_EXCLUDES_VIDEO: FILM_STUDY_CONSENT_ADULT_PHOTO_ONLY,
  SHADOW_FILM_CONSENT_ADULT_EXCLUDES_VIDEO: FILM_STUDY_CONSENT_ADULT_PHOTO_ONLY,
  ADULT_OWN_CONSENT_UNREADABLE: FILM_STUDY_CONSENT_ADULT_UNREADABLE,
  SHADOW_FILM_CONSENT_ADULT_UNREADABLE: FILM_STUDY_CONSENT_ADULT_UNREADABLE,
};
// Shown exactly as approved, without the "Film Study:" label the other
// status lines carry -- each already begins with it.
const FILM_STUDY_CONSENT_SENTENCES = new Set(Object.values(FILM_STUDY_CONSENT_MESSAGES));

// "accept rate", never "accuracy". What this panel reports is how often a
// coach agreed with the model, which is not the same claim as the model being
// correct -- a coach can accept a proposal that was wrong, or reject one that
// was right. Calling it accuracy would promote an agreement rate into a
// correctness rate, which is the exact overclaim this whole panel exists to
// avoid.
const VALIDATION_LOAD_ERROR = 'Unable to load the coach accept rate for this model.';

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/*
 * POSE DRAFTS (ALGO-POSE-SLICE-5; design 5.4; #3128 R3128-03). While a draft is
 * open, the server leaves the Film Study notes on its video out of every read,
 * and this page holds them back too, by video, whatever order the answers
 * arrive in. Only the server's lock-1 words (behaviourDrafts.ts NOT_OPEN) mean
 * drafts are not open here at all; any other refusal says nothing about them.
 */
const POSE_DRAFTS_NOT_OPEN = 'Pose drafts are not open here.';

// 5-C's own keys in the held set: never a draft id (a uuid), so no list shows one open.
const SENDING_KEY = 'sending-';
const MADE_KEY = 'made-';
const MAYBE_KEY = 'maybe-';
// Never changed in place: a let-go makes a new set (R3149-C02).
const NOTHING_WAITING: { videos: ReadonlySet<string>; all: boolean } = { videos: new Set<string>(), all: false };
const SENDING_LINE = 'A pose draft is being made on a video here, so its Film Study notes are not listed for now.';
const MAYBE_LINE = 'It is not known whether a pose draft was made on a video here, so its Film Study notes are not listed until this page is opened again.';

const keepDrafts = <T,>(from: Record<string, T>, ids: Set<string>): Record<string, T> =>
  Object.fromEntries(Object.entries(from).filter(([id]) => ids.has(id)));

/**
 * A 409 from GET /api/pilot/video/[videoId] is a STATED refusal -- a guardian
 * consent condition the route authored a specific, safe-to-show message for
 * (photo-only consent, or a standing withdrawal). Those must reach the coach
 * verbatim: "Could not load video" for a consent refusal tells them nothing
 * they can act on and reads as a fault to retry, when the actual answer is
 * that a guardian has to sign. Every other status keeps the generic text --
 * 404 is deliberately indistinguishable between "not there" and "not yours"
 * (the route's own 403-vs-404 rule), and a 500 body is a fixed
 * "Internal server error" with nothing useful in it. Same shape the
 * calibration console's readError already uses against this same route.
 */
async function openVideoRefusal(response: Response): Promise<string> {
  if (response.status !== 409) return 'Could not load video';
  try {
    const payload = (await response.json()) as { error?: unknown };
    return typeof payload.error === 'string' && payload.error ? payload.error : 'Could not load video';
  } catch {
    return 'Could not load video';
  }
}

/** The projector the room is lit by: a drawing, with nothing to say or press. */
function Projector() {
  const reel = (x: number, y: number, r: number) => (
    <g transform={`translate(${x} ${y})`}>
      <circle r={r} fill="#8d8f8a" stroke="#0d0a07" strokeWidth="4" />
      <circle r={r * 0.86} fill="#2a1a10" />
      <circle r={r * 0.56} fill="#8d8f8a" />
      {[0, 72, 144, 216, 288].map((turn) => <circle key={turn} r={r * 0.15} cy={-r * 0.35} fill="#17100b" transform={`rotate(${turn})`} />)}
      <circle r={r * 0.12} fill="#e3bb56" />
    </g>
  );
  return (
    <svg className={s.projector} viewBox="0 0 230 190" aria-hidden="true" focusable="false">
      <path d="M96 78 74 104M196 84l-8 24" stroke="#2a1a10" strokeWidth="6" />
      <path d="m92 74 24 34M160 80l-10 28" stroke="#5d615c" strokeWidth="13" />
      <path d="M70 150h140l12 26H58z" fill="#17100b" />
      <path d="M66 100h146v54H66z" fill="#3f4a42" stroke="#0d0a07" strokeWidth="4" />
      <path d="M68 102h142v8H68z" fill="#76857a" />
      <path d="M150 120h48M150 129h48M150 138h48" stroke="#0d0a07" strokeWidth="4" />
      <path d="M78 116h56v30H78z" fill="#2a332d" stroke="#0d0a07" strokeWidth="3" />
      <path d="M30 116h38v28H30z" fill="#a7aaa4" stroke="#0d0a07" strokeWidth="4" />
      <path d="M16 110h16v40H16z" fill="#c99b3c" stroke="#0d0a07" strokeWidth="4" />
      <circle cx="106" cy="131" r="8" fill="#e3bb56" stroke="#0d0a07" strokeWidth="3" />
      {reel(80, 46, 38)}
      {reel(174, 52, 46)}
    </svg>
  );
}

export default function CoachVideoAnalysisPage() {
  /* The new look is this same markup in other clothes: a dark back room with a projector and its screen, a cutting
     table with the footage in cans, and a clipboard with what waits for a verdict. */
  const rebuilt = useRoomLook('filmRoom') === 'new';
  const wear = (old: string, dressed: string) => (rebuilt ? dressed : old);
  const small = rebuilt ? undefined : 't-eyebrow';
  const paper = rebuilt ? '' : undefined;
  const session = usePilotSession();
  const [videos, setVideos] = useState<VideoSession[]>([]);
  const [videoError, setVideoError] = useState('');
  /* Only the library READ. videoError also carries open and release
     failures, which say nothing about whether the library loaded. */
  const [videosUnreadable, setVideosUnreadable] = useState(false);
  /* The library is the newest page of the gym's clips (COACHREACH-1 PR c;
     REVIEW-3P 30C-F2). videosMore says older ones exist; "Show older"
     appends them. videosRef is the list as held, for the cursor and for a
     re-read that must not drop what the coach paged back to. */
  const [videosMore, setVideosMore] = useState(false);
  const [olderVideosLoading, setOlderVideosLoading] = useState(false);
  const [olderVideosFailed, setOlderVideosFailed] = useState(false);
  const videosRef = useRef<VideoSession[]>([]);
  const olderGuard = useRef<OlderGuard['current']>(null) as OlderGuard;
  const footageListRef = useRef<HTMLDivElement>(null);
  const footageHeadingRef = useRef<HTMLHeadingElement>(null);
  const focusAfterOlder = useFocusAfterOlder();
  const [observations, setObservations] = useState<ShadowObservationItem[]>([]);
  const [observationError, setObservationError] = useState('');
  const [athletes, setAthletes] = useState<AthleteOption[]>([]);
  // The one Video Library row whose clip tags are open (staff tagging, OD-2026-10-04-003).
  const [taggingVideoId, setTaggingVideoId] = useState<string | null>(null);
  const [clipTagsVersion, setClipTagsVersion] = useState(0);
  const [releasingVideoId, setReleasingVideoId] = useState<string | null>(null);
  const [previewingVideoId, setPreviewingVideoId] = useState<string | null>(null);
  // Which videos this reviewer has actually opened for review. A SET of ids
  // rather than "is the player open right now": activeVideo is a single slot,
  // so opening a second video would otherwise silently retract the first
  // one's inspection and re-lock a Release the coach had earned.
  const [previewedVideoIds, setPreviewedVideoIds] = useState<Set<string>>(new Set());

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadNotes, setUploadNotes] = useState('');
  const [uploadAthleteId, setUploadAthleteId] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState('');

  const [activeVideo, setActiveVideo] = useState<{ url: string; title: string } | null>(null);
  const [loadingVideoId, setLoadingVideoId] = useState<string | null>(null);

  const [filmStudyJobs, setFilmStudyJobs] = useState<Record<string, FilmStudyJobState>>({});
  // Everything the read returns (state=all): the queue below is its pending and
  // corrected rows, the accepted section is its accepted rows.
  const [allProposals, setAllProposals] = useState<FilmStudyProposal[]>([]);
  const [proposalsError, setProposalsError] = useState('');
  // Numbered, so only the newest proposals read is drawn. `proposalsUnread`: that read failed (a
  // verdict's or an escalation's error also lands in proposalsError, and says nothing of the read).
  const proposalsRead = useRef(0);
  const [proposalsUnread, setProposalsUnread] = useState(false);

  // The draft list (null until it answers), and the held set: each open draft
  // read, by id, to its video. A draft's video is fixed when it is made (the
  // row is append-only), so a known id is not read again. `unresolved` is an
  // open draft whose video is not known yet; while there is one, no note shows.
  const [poseDrafts, setPoseDrafts] = useState<PoseDraftList | null>(null);
  const [heldByDraft, setHeldByDraft] = useState<Record<string, string | null>>({});
  const [unresolvedDrafts, setUnresolvedDrafts] = useState<Record<string, 'reading' | 'failed'>>({});
  const heldRef = useRef(heldByDraft);
  const unresolvedRef = useRef(unresolvedDrafts);
  const poseDraftsRead = useRef(0);
  const setHeld = (next: Record<string, string | null>) => { heldRef.current = next; setHeldByDraft(next); };
  const setUnresolved = (next: Record<string, 'reading' | 'failed'>) => { unresolvedRef.current = next; setUnresolvedDrafts(next); };
  // R3149-C02: a video let go stays off until a proposals read sent after it answers; `all`, when an unresolved draft,
  // whose video is not known, was let go. Each let-go is followed at once by a new read, and only the newest read is
  // drawn, so the one that lands is always fresh enough to clear them all. While it is out, no note is drawn, under the
  // checking line; once it fails, those videos stay off under the queue's own error.
  const [awaitingFresh, setAwaitingFresh] = useState(NOTHING_WAITING);
  const freshRef = useRef(awaitingFresh);
  const setFresh = (next: { videos: ReadonlySet<string>; all: boolean }) => { freshRef.current = next; setAwaitingFresh(next); };
  /** Sets the held set, and keeps every video it lets go off until a fresh read. True when one is let go. */
  const letGo = (next: Record<string, string | null>, unknownVideo = false) => {
    const still = new Set(Object.values(next));
    const gone = Object.values(heldRef.current).filter((video): video is string => video !== null && !still.has(video));
    setHeld(next);
    if (gone.length === 0 && !unknownVideo) return false;
    setFresh({ videos: new Set([...freshRef.current.videos, ...gone]), all: freshRef.current.all || unknownVideo });
    return true;
  };

  const unresolvedStates = Object.values(unresolvedDrafts);
  const notesHeldBack = unresolvedStates.includes('failed') ? 'failed'
    : poseDrafts === null || unresolvedStates.includes('reading')
      || ((awaitingFresh.all || awaitingFresh.videos.size > 0) && !proposalsUnread) ? 'checking' : '';
  const heldVideos = new Set([...Object.values(heldByDraft), ...awaitingFresh.videos]);
  const shownProposals = notesHeldBack || awaitingFresh.all ? [] : allProposals.filter((p) => !heldVideos.has(p.video_session_id));
  const proposals = shownProposals.filter((p) => p.review_state === 'pending_review' || p.review_state === 'corrected');
  const acceptedProposals = shownProposals.filter((p) => p.review_state === 'accepted');
  const poseDraftUnchecked = poseDrafts?.kind === 'refused' || poseDrafts?.kind === 'unreadable';
  const poseDraftLine = notesHeldBack === 'checking' ? 'Checking for open pose drafts.'
    : notesHeldBack === 'failed' ? 'Which Film Study notes are held for an open pose draft could not be checked, so none are shown here.'
    : proposalsUnread ? ''
    : poseDraftUnchecked ? 'Whether any Film Study notes are held for an open pose draft could not be checked.'
    : (poseDrafts?.kind === 'list' && poseDrafts.drafts.some((d) => d.state === 'open' && d.athleteId !== null))
      || Object.keys(heldByDraft).some((key) => key.startsWith(MADE_KEY))
      ? 'While a pose draft is open, Film Study notes on its video are not listed here. They come back when it is closed or withdrawn.'
      : '';
  const [resolvingProposalId, setResolvingProposalId] = useState<string | null>(null);
  const [correctionDrafts, setCorrectionDrafts] = useState<Record<string, string>>({});
  const [missedAthleteId, setMissedAthleteId] = useState('');
  const [missedVideoSessionId, setMissedVideoSessionId] = useState('');
  const [missedObservation, setMissedObservation] = useState('');
  const [missedSubmitting, setMissedSubmitting] = useState(false);
  const [missedError, setMissedError] = useState('');

  // Escalate to Compliance. null rules = not loaded yet; the control only
  // appears once there is a rule to file against.
  const [complianceRules, setComplianceRules] = useState<ComplianceRuleOption[] | null>(null);
  const [complianceRulesError, setComplianceRulesError] = useState('');
  const [escalationRuleDrafts, setEscalationRuleDrafts] = useState<Record<string, string>>({});
  const [escalatingProposalId, setEscalatingProposalId] = useState<string | null>(null);
  // Proposals filed during this visit, keyed by proposal id, holding the rule
  // they were filed under -- so the row says what happened and cannot be
  // filed twice from here by a second click. Filings from earlier visits, or
  // by another coach, come back on the proposal itself; escalationsFor shows
  // the server's list plus any filing from this visit it does not name yet.
  const [escalatedProposals, setEscalatedProposals] = useState<Record<string, ProposalEscalation[]>>({});
  const escalationsFor = (proposal: FilmStudyProposal): ProposalEscalation[] => {
    const fromServer = proposal.escalations ?? [];
    const named = new Set(fromServer.map((filing) => filing.rule_name));
    const thisVisit = (escalatedProposals[proposal.proposal_id] ?? []).filter((filing) => !named.has(filing.rule_name));
    return [...fromServer, ...thisVisit];
  };

  const [validation, setValidation] = useState<FilmStudyValidationReport | null>(null);
  const [validationSummary, setValidationSummary] = useState('');
  const [validationError, setValidationError] = useState('');

  // Reloaded alongside the queue, and again after every verdict: settling a
  // proposal changes the very number this panel reports, so a stale figure
  // above a queue the coach just worked would be the wrong kind of wrong.
  const loadValidation = () => {
    void (async () => {
      try {
        const res = await fetch(`${apiBase()}/api/pilot/shadow/film-study/validation`, {
          credentials: 'include',
        });
        if (!res.ok) throw new Error(VALIDATION_LOAD_ERROR);
        const data = (await res.json()) as {
          validation?: FilmStudyValidationReport;
          summary?: string;
        };
        if (!data.validation) throw new Error(VALIDATION_LOAD_ERROR);
        setValidation(data.validation);
        setValidationSummary(data.summary ?? '');
        setValidationError('');
      } catch (err) {
        setValidation(null);
        setValidationError(err instanceof Error ? err.message : VALIDATION_LOAD_ERROR);
      }
    })();
  };

  const loadProposals = () => {
    const read = ++proposalsRead.current;
    void (async () => {
      try {
        const res = await fetch(`${apiBase()}/api/pilot/shadow/film-study/proposals?state=all`, {
          credentials: 'include',
        });
        if (!res.ok) throw new Error('Unable to load the Film Study review queue');
        const data = (await res.json()) as { proposals?: FilmStudyProposal[] };
        if (read !== proposalsRead.current) return;
        setAllProposals(data.proposals ?? []);
        if (freshRef.current.all || freshRef.current.videos.size > 0) {
          freshRef.current = NOTHING_WAITING;
          setAwaitingFresh(NOTHING_WAITING);
        }
        setProposalsError('');
        setProposalsUnread(false);
      } catch (err) {
        if (read !== proposalsRead.current) return;
        setProposalsUnread(true);
        setProposalsError(err instanceof Error ? err.message : 'Unable to load the Film Study review queue');
      }
    })();
  };

  // The gym's draft list, and the video of every open draft in it. A failed or
  // refused read never shrinks the held set: only a list read that succeeds,
  // with every one of its draft reads, lets go of a draft it no longer shows open.
  const loadPoseDrafts = () => {
    if (session.role === 'platform_owner') {
      setPoseDrafts({ kind: 'not_here' });
      return;
    }
    const read = ++poseDraftsRead.current;
    void (async () => {
      let answer: PoseDraftList = { kind: 'unreadable' };
      try {
        const res = await fetch(`${apiBase()}/api/pilot/coach/behaviour-drafts`, { credentials: 'include', cache: 'no-store' });
        const body = (await res.json().catch(() => ({}))) as { drafts?: unknown; error?: unknown };
        if (res.ok && Array.isArray(body.drafts)) answer = { kind: 'list', drafts: body.drafts as PoseDraftRow[] };
        else if (res.status === 403 && body.error === POSE_DRAFTS_NOT_OPEN) answer = { kind: 'not_here' };
        // Any refusal of access, with words or none, would only come back the same, and the reader drops an open panel
        // on it (R3149-C03).
        else if (res.status === 401 || res.status === 403 || res.status === 404) {
          answer = { kind: 'refused', words: typeof body.error === 'string' && body.error ? body.error : `The server answered ${res.status}.` };
        }
      } catch {
        // No answer: unreadable.
      }
      if (read !== poseDraftsRead.current) return;
      setPoseDrafts(answer);
      if (answer.kind !== 'list') return;
      const open = answer.drafts.filter((draft) => draft.state === 'open');
      if (open.length > 0) loadProposals();
      // An out-of-reach row cannot be read (the server refuses it), and its
      // athlete's notes are not in this coach's queue, so a row never met holds
      // nothing back. One that was unresolved stays so until it is closed.
      const toRead = open.filter((draft) => draft.athleteId !== null && !(draft.draftId in heldRef.current));
      setUnresolved({ ...unresolvedRef.current, ...Object.fromEntries(toRead.map((draft) => [draft.draftId, 'reading' as const])) });
      // Every answer counts, even after a newer list read: a draft's video cannot change.
      const readsOk = await Promise.all(toRead.map(async ({ draftId }) => {
        try {
          const res = await fetch(`${apiBase()}/api/pilot/coach/behaviour-drafts/${encodeURIComponent(draftId)}`, { credentials: 'include', cache: 'no-store' });
          const body = (await res.json().catch(() => ({}))) as { draft?: { videoSessionId?: unknown } };
          const video = body.draft?.videoSessionId;
          // Only while the draft is unresolved: one let go since, or held by another read, is not taken back.
          if (res.ok && (typeof video === 'string' || video === null)) {
            if (!(draftId in unresolvedRef.current)) return true;
            setHeld({ ...heldRef.current, [draftId]: video });
            const rest = { ...unresolvedRef.current };
            delete rest[draftId];
            setUnresolved(rest);
            return true;
          }
        } catch {
          // No answer: still unresolved.
        }
        if (draftId in unresolvedRef.current) setUnresolved({ ...unresolvedRef.current, [draftId]: 'failed' });
        return false;
      }));
      if (read !== poseDraftsRead.current || readsOk.includes(false)) return;
      const openIds = new Set(open.map((draft) => draft.draftId));
      const drafts = keepDrafts(heldRef.current, openIds);
      const held = { ...drafts };
      for (const [key, video] of Object.entries(heldRef.current)) {
        if (key.startsWith(SENDING_KEY) || key.startsWith(MAYBE_KEY)) held[key] = video;
      }
      const unresolvedGone = Object.keys(unresolvedRef.current).some((draftId) => !openIds.has(draftId));
      const released = Object.keys(heldRef.current).some((key) => !(key in held)) || unresolvedGone;
      letGo(held, unresolvedGone);
      setUnresolved(keepDrafts(unresolvedRef.current, openIds));
      if (released) loadProposals();
    })();
  };

  // 5-C: a make holds its video from the moment it is sent, and a refusal lets go, but a 409: it may mean an open draft
  // already holds the clip, so it is held like a made one (R3149-C01). A made key goes once the next list read, with its
  // draft reads, has settled: by then an open draft on the video holds it by the draft's id. A make whose answer was not
  // known may commit at any time after: the server reads the video before its transaction, and a withdraw of any other
  // draft frees the clip (behaviourDrafts.ts). No list read can show that it never will, so its key stays for the life of
  // the page.
  const madeHolds = useRef(0);
  const holdMake = (videoSessionId: string) => {
    madeHolds.current += 1;
    const sending = `${SENDING_KEY}${madeHolds.current}`;
    setHeld({ ...heldRef.current, [sending]: videoSessionId });
    return (outcome: MakeOutcome) => {
      const next = { ...heldRef.current };
      delete next[sending];
      if (outcome === 'refused') {
        if (letGo(next)) loadProposals();
        return;
      }
      madeHolds.current += 1;
      const key = `${outcome === 'not_known' ? MAYBE_KEY : MADE_KEY}${madeHolds.current}`;
      setHeld({ ...next, [key]: videoSessionId });
      loadPoseDrafts();
    };
  };
  const draftAdmin = session.role === 'organization_admin';

  // One chain per video: the timer lives here so a new request replaces it and
  // leaving the page ends it.
  const filmStudyTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  // The job each video is currently watching; a read that lands for any other
  // job (an older chain), or after the page is gone, is ignored.
  const filmStudyActive = useRef<Record<string, string>>({});
  const filmStudyGone = useRef(false);

  // resumed: this job id came from browser storage, not from this visit's own
  // request. If the server refuses the read (401, 403, 404) it is not this
  // coach's job to show: drop it silently and show nothing.
  const pollFilmStudyJob = (videoSessionId: string, jobId: string, attempt: number, resumed = false, delayOverrideMs?: number) => {
    const phaseEnd = FILM_STUDY_POLL_FAST_ATTEMPTS + FILM_STUDY_POLL_SLOW_ATTEMPTS;
    const delayMs = delayOverrideMs
      ?? (attempt < FILM_STUDY_POLL_FAST_ATTEMPTS
        ? FILM_STUDY_POLL_FAST_MS
        : attempt < phaseEnd ? FILM_STUDY_POLL_SLOW_MS : FILM_STUDY_POLL_IDLE_MS);

    filmStudyActive.current[videoSessionId] = jobId;
    // A request that lands after the page is gone keeps its saved id (for the
    // next visit) but starts no chain.
    if (filmStudyGone.current) return;
    clearTimeout(filmStudyTimers.current[videoSessionId]);
    filmStudyTimers.current[videoSessionId] = setTimeout(() => {
      void (async () => {
        const stale = () => filmStudyGone.current || filmStudyActive.current[videoSessionId] !== jobId;
        const next = () => {
          if (stale()) return;
          const keepResumed = resumed;
          const nextAttempt = attempt + 1;
          if (nextAttempt === phaseEnd) {
            setFilmStudyJobs((current) => (current[videoSessionId]?.jobId === jobId
              ? { ...current, [videoSessionId]: { status: 'processing', jobId, message: FILM_STUDY_STILL_PROCESSING_MESSAGE } }
              : current));
          }
          pollFilmStudyJob(videoSessionId, jobId, nextAttempt, keepResumed);
        };
        try {
          const res = await fetch(
            `${apiBase()}/api/pilot/shadow/video-analysis?jobId=${encodeURIComponent(jobId)}`,
            { credentials: 'include' },
          );
          if (stale()) return;
          if (resumed && (res.status === 401 || res.status === 403 || res.status === 404)) {
            saveFilmStudyJob(videoSessionId, null);
            setFilmStudyJobs((current) => {
              if (current[videoSessionId]?.jobId !== jobId) return current;
              const rest = { ...current };
              delete rest[videoSessionId];
              return rest;
            });
            return;
          }
          // A resumed job answered with a server error or throttle is not
          // known to be over: keep the saved id and try again.
          if (resumed && !res.ok) return next();
          const data = (await res.json().catch(() => ({}))) as {
            status?: FilmStudyJobStatus;
            message?: string;
            reason?: string;
          };
          if (stale()) return;
          // An answer with no job status in it (a 5xx, a throttle, an HTML error
          // page during a deploy) says nothing about the job: keep watching. A
          // refused session (401, 403) cannot recover by waiting: it ends as before.
          if (data.status === undefined && res.status !== 401 && res.status !== 403) return next();
          const status = data.status ?? 'failed';
          const message =
            (status === 'failed' && data.reason && FILM_STUDY_CONSENT_MESSAGES[data.reason])
            || (data.message ?? 'Film Study job status unavailable.');

          if (status === 'completed' || status === 'failed' || status === 'unavailable') {
            saveFilmStudyJob(videoSessionId, null);
            setFilmStudyJobs((current) => ({ ...current, [videoSessionId]: { status, jobId, message } }));
            if (status === 'completed') loadProposals();
            return;
          }
          // Past the slow phase the "still processing" sentence stands in for
          // the server's own, so it does not flicker back each minute.
          setFilmStudyJobs((current) => ({
            ...current,
            [videoSessionId]: {
              status,
              jobId,
              message: attempt + 1 >= phaseEnd ? FILM_STUDY_STILL_PROCESSING_MESSAGE : message,
            },
          }));
          next();
        } catch {
          // A transient network error while polling is not the job failing --
          // keep trying on the same schedule rather than reporting failure for
          // a fetch that simply didn't land.
          next();
        }
      })();
    }, delayMs);
  };

  // Reopened page: pick up the jobs this device started and kept the id of.
  // First read at once, then the slow pace.
  useEffect(() => {
    const timers = filmStudyTimers.current;
    filmStudyGone.current = false;
    const saved = readSavedFilmStudyJobs();
    const entries = Object.entries(saved);
    if (entries.length > 0) {
      setFilmStudyJobs((current) => {
        const resumed = { ...current };
        for (const [videoSessionId, jobId] of entries) {
          if (!resumed[videoSessionId]) {
            resumed[videoSessionId] = { status: 'processing', jobId, message: FILM_STUDY_RESUMED_MESSAGE };
          }
        }
        return resumed;
      });
      for (const [videoSessionId, jobId] of entries) {
        pollFilmStudyJob(videoSessionId, jobId, FILM_STUDY_POLL_FAST_ATTEMPTS, true, 0);
      }
    }
    return () => {
      filmStudyGone.current = true;
      for (const timer of Object.values(timers)) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const requestFilmStudy = async (videoSessionId: string) => {
    setFilmStudyJobs((current) => ({
      ...current,
      [videoSessionId]: { status: 'requesting', message: 'Requesting Film Study analysis...' },
    }));

    try {
      const res = await fetch(`${apiBase()}/api/pilot/shadow/video-analysis`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ videoSessionId }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        status?: FilmStudyJobStatus;
        jobId?: string;
        message?: string;
        code?: string;
      };
      const status = data.status ?? 'failed';
      const message =
        (res.status === 409 && data.code && FILM_STUDY_CONSENT_MESSAGES[data.code])
        || (data.message ?? `Request failed (${res.status}).`);

      setFilmStudyJobs((current) => ({
        ...current,
        [videoSessionId]: { status, jobId: data.jobId, message },
      }));

      if (status === 'queued' && data.jobId) {
        saveFilmStudyJob(videoSessionId, data.jobId);
        pollFilmStudyJob(videoSessionId, data.jobId, 0);
      }
    } catch (err) {
      setFilmStudyJobs((current) => ({
        ...current,
        [videoSessionId]: {
          status: 'failed',
          message: err instanceof Error ? err.message : 'Request failed.',
        },
      }));
    }
  };

  const resolveProposal = async (
    proposal: FilmStudyProposal,
    verdict: 'accepted' | 'rejected' | 'corrected',
  ) => {
    // A correction without replacement wording would settle as 'corrected'
    // while reading, downstream, as agreement. Refused here as well as in the
    // server module so the coach sees why nothing happened.
    const correctedText = (correctionDrafts[proposal.proposal_id] ?? '').trim();
    if (verdict === 'corrected' && !correctedText) {
      setProposalsError('Write the corrected observation before recording a correction.');
      return;
    }

    setResolvingProposalId(proposal.proposal_id);
    try {
      const res = await fetch(`${apiBase()}/api/pilot/shadow/film-study/proposals`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          proposal_id: proposal.proposal_id,
          verdict,
          ...(verdict === 'corrected' ? { corrected_observation_text: correctedText } : {}),
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error ?? `Could not record verdict (${res.status}).`);
      }

      if (verdict === 'corrected') {
        // A correction is a PASS, not an exit. The proposal stays in the queue
        // so the coach can rework it again, or accept once the wording is
        // finally right -- dropping it here would make "correct until it is
        // right" impossible to actually do.
        loadProposals();
      } else {
        // Accepting and rejecting are both exits, so the row leaves the queue.
        // An accepted one then shows in the accepted section; a rejected one
        // is read but not drawn.
        setAllProposals((current) => current.map((p) => (
          p.proposal_id === proposal.proposal_id ? { ...p, review_state: verdict } : p
        )));
      }

      setCorrectionDrafts((current) => {
        const next = { ...current };
        delete next[proposal.proposal_id];
        return next;
      });
      setProposalsError('');
      // This verdict IS one more data point in the measurement above, so the
      // panel is re-read rather than left showing the figure from before the
      // coach acted.
      loadValidation();
    } catch (err) {
      setProposalsError(err instanceof Error ? err.message : 'Could not record verdict.');
    } finally {
      setResolvingProposalId(null);
    }
  };

  /**
   * Escalate to Compliance: file a compliance violation from a proposal.
   *
   * Until this existed nothing in the app could file one, so the Compliance
   * Center and the coach morning read both read a list nothing added to. The violation is filed against the proposal's own
   * athlete and video, at the chosen rule's own severity, and names the
   * proposal it came from.
   *
   * Escalating is not a verdict. The proposal stays in the queue and still
   * needs Accept, Correct or Reject -- whether the model described the clip
   * well and whether the clip shows a rule being broken are separate calls.
   */
  const escalateProposal = async (proposal: FilmStudyProposal) => {
    const ruleId = escalationRuleDrafts[proposal.proposal_id] ?? '';
    const rule = (complianceRules ?? []).find((r) => r.rule_id === ruleId);
    if (!rule) {
      setProposalsError('Choose the compliance rule this breaks before escalating.');
      return;
    }

    setEscalatingProposalId(proposal.proposal_id);
    try {
      const res = await fetch(`${apiBase()}/api/pilot/compliance/violations`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rule_id: rule.rule_id,
          athlete_id: proposal.athlete_id,
          video_session_id: proposal.video_session_id,
          severity: rule.severity,
          details: { source: 'film_study_proposal', proposal_id: proposal.proposal_id },
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string; violation_id?: unknown };
        // 409 naming the existing violation: already filed under this rule (on
        // another visit or by another coach). Nothing new was written, and the
        // row says it is filed. Any other refusal is shown as before.
        if (!(res.status === 409 && typeof err.violation_id === 'string')) {
          throw new Error(err.error ?? `Could not escalate to Compliance (${res.status}).`);
        }
      }
      // A new filing was made at the rule's severity, which the page sent. An
      // existing one (409) may have been filed at another severity, so none is
      // shown for it until the queue is re-read and carries the stored one.
      const alreadyFiled = !res.ok;
      setEscalatedProposals((current) => ({
        ...current,
        [proposal.proposal_id]: [
          ...(current[proposal.proposal_id] ?? []),
          { rule_name: rule.rule_name, severity: alreadyFiled ? null : rule.severity },
        ],
      }));
      if (alreadyFiled) loadProposals();
      setProposalsError('');
    } catch (err) {
      setProposalsError(err instanceof Error ? err.message : 'Could not escalate to Compliance.');
    } finally {
      setEscalatingProposalId(null);
    }
  };

  /**
   * The missed detection. Without this the queue only ever holds what the
   * model produced, so a model that proposes one easy observation per video
   * and gets it accepted is indistinguishable from one that finds everything.
   */
  const submitMissedObservation = async () => {
    const athleteId = missedAthleteId.trim();
    const videoSessionId = missedVideoSessionId.trim();
    const observationText = missedObservation.trim();
    if (!athleteId || !videoSessionId || !observationText) {
      setMissedError('Athlete, video and the observation are all required.');
      return;
    }

    setMissedSubmitting(true);
    try {
      const res = await fetch(`${apiBase()}/api/pilot/shadow/film-study/proposals`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          athlete_id: athleteId,
          video_session_id: videoSessionId,
          observation_text: observationText,
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error ?? `Could not record the observation (${res.status}).`);
      }
      setMissedObservation('');
      setMissedError('');
      // It lands pending like anything else, so it appears in the queue above
      // rather than silently counting itself as settled.
      loadProposals();
    } catch (err) {
      setMissedError(err instanceof Error ? err.message : 'Could not record the observation.');
    } finally {
      setMissedSubmitting(false);
    }
  };

  const loadVideos = () => {
    void (async () => {
      try {
        // Down to the oldest clip already shown, so an upload or a release
        // never drops the older clips the coach paged back to.
        // If "Show older" appended while a read was in flight, that read
        // stops at the old end: read again down to the new one rather than
        // drop what was just shown (at most three times).
        let held = videosRef.current;
        let page = await readCoachVideosThrough<VideoSession>(held);
        for (let again = 0; page !== null && videosRef.current !== held && again < 3; again += 1) {
          held = videosRef.current;
          page = await readCoachVideosThrough<VideoSession>(held);
        }
        if (page === null) throw new Error('Failed to load video library');
        if (videosRef.current !== held) return;
        videosRef.current = page.items;
        setVideos(page.items);
        setVideosMore(page.more);
        setOlderVideosFailed(false);
        setVideosUnreadable(false);
        setVideoError('');
      } catch (err) {
        setVideosUnreadable(true);
        setVideoError(err instanceof Error ? err.message : 'Failed to load video library');
      }
    })();
  };

  const showOlderVideos = async () => {
    const oldest = videosRef.current[videosRef.current.length - 1];
    if (!oldest) return;
    // A ref, so two quick presses send one read.
    const readOut = beginOlderRead(olderGuard, 'videos');
    if (!readOut) return;
    setOlderVideosLoading(true);
    setOlderVideosFailed(false);
    try {
      const page = await fetchCoachVideoPage<VideoSession>({ before: oldest });
      if (page === null) throw new Error('Could not load older videos.');
      // A re-read that landed meanwhile has replaced the list: drop this
      // page rather than append it twice.
      const held = videosRef.current;
      if (held[held.length - 1]?.video_session_id !== oldest.video_session_id) return;
      const next = [...held, ...page.items];
      videosRef.current = next;
      setVideos(next);
      setVideosMore(page.more);
      // The last page takes the button away: focus goes to the first clip added, else the list's heading.
      if (!page.more) {
        const firstAdded = page.items[0]?.video_session_id ?? null;
        focusAfterOlder(() => findAddedRow(footageListRef.current, firstAdded) ?? footageHeadingRef.current);
      }
    } catch {
      setOlderVideosFailed(true);
    } finally {
      endOlderRead(olderGuard, readOut);
      setOlderVideosLoading(false);
    }
  };

  // The draft list waits for the session's role: a platform owner makes no read.
  // Once, when the role is known; loadPoseDrafts is remade every render.
  useEffect(() => {
    if (!session.loading) loadPoseDrafts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.loading]);

  useEffect(() => {
    loadVideos();
    loadProposals();
    loadValidation();
    void (async () => {
      try {
        const res = await fetch(`${apiBase()}/api/pilot/shadow/observation-projection`, {
        credentials: 'include',
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ limit: 30 }),
        });
        if (!res.ok) throw new Error('Unable to load SHADOW observations');
        const data = (await res.json()) as { items?: ShadowObservationItem[] };
        setObservations(data.items ?? []);
      } catch (err) {
        setObservationError(err instanceof Error ? err.message : 'Unable to load SHADOW observations');
      }
    })();
  }, []);

  // Athlete options for the pickers on this page, loaded once. A coach reads
  // the whole gym roster from this route, so the picker is the coach's own
  // athletes by name instead of a UUID they were expected to know. A viewer
  // whose role gets an empty or refused list simply sees no options -- the
  // upload and observation writes are the real gate.
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch(`${apiBase()}/api/pilot/athletes/list`, {
          credentials: 'include',
          signal: controller.signal,
        });
        if (!res.ok) return;
        const data = (await res.json()) as { items?: AthleteOption[] };
        if (controller.signal.aborted) return;
        setAthletes(data.items ?? []);
      } catch {
        // Silent: the picker degrades to empty, and the rest of the page still
        // reads. A failed roster load is not a failed video library.
      }
    })();
    return () => controller.abort();
  }, []);

  // The rules a proposal can be escalated under, loaded once. Unlike the
  // roster above, a failure here is said out loud: a missing Escalate control
  // with no reason reads as "this page cannot do that", which is untrue.
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch(`${apiBase()}/api/pilot/compliance/rules`, {
          credentials: 'include',
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(COMPLIANCE_RULES_LOAD_ERROR);
        const data = (await res.json()) as { rules?: ComplianceRuleOption[] };
        if (controller.signal.aborted) return;
        setComplianceRules(data.rules ?? []);
        setComplianceRulesError('');
      } catch {
        if (controller.signal.aborted) return;
        setComplianceRules(null);
        setComplianceRulesError(COMPLIANCE_RULES_LOAD_ERROR);
      }
    })();
    return () => controller.abort();
  }, []);

  // Both the library and the review queue store an athlete_id, and a UUID
  // tells a coach nothing about which of their athletes a row is about. The
  // roster read above is the only place a name exists on this page, so ids
  // resolve through it -- falling back to the raw id rather than an empty
  // string, because a row about an athlete the roster read never returned must
  // still be identifiable enough to ask about.
  const athleteLabel = (athleteId: string): string =>
    athletes.find((athlete) => athlete.athlete_id === athleteId)?.full_name ?? athleteId;

  const handleUpload = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    const file = fileInputRef.current?.files?.[0];
    if (!file) { setUploadStatus('Select a video file first.'); return; }
    setUploading(true);
    setUploadStatus('Uploading...');
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('title', uploadTitle || file.name);
      form.append('notes', uploadNotes);
      if (uploadAthleteId.trim()) form.append('athlete_id', uploadAthleteId.trim());
      const res = await fetch(`${apiBase()}/api/pilot/video/upload`, {
        credentials: 'include', method: 'POST', body: form });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error ?? `Upload failed (${res.status})`);
      }
      setUploadStatus('Upload accepted and held for review. Release it in the library below to make it playable.');
      setUploadTitle(''); setUploadNotes(''); setUploadAthleteId('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      loadVideos();
    } catch (err) {
      setUploadStatus(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
    }
  };

  // The uploading coach is the person who can attest that the footage is what
  // it claims to be, so only they -- and organization admins -- are offered
  // the control. The API enforces the same boundary.
  const canRelease = (video: VideoSession): boolean => {
    if (video.status !== 'quarantined') return false;
    if (isOrganizationAdminSessionRole(session.role)) return true;
    return session.accountId !== null && video.uploaded_by_account_id === session.accountId;
  };

  // Watch a video BEFORE releasing it. The ordinary read path refuses
  // anything that is not 'ready', so until this existed the Release button
  // was a click made blind -- a release that cannot see the footage is the
  // rubber stamp intake/document-link already warned about for documents.
  // The link is a 15-minute SAS and every issuance is audited.
  //
  // Merely OFFERING the watch was still a rubber stamp with a nicer surface:
  // an ungated Release meant nothing ever obliged the reviewer to look. So
  // this is now the precondition for Release, not an option beside it.
  const previewForRelease = async (videoId: string, title: string) => {
    setPreviewingVideoId(videoId);
    try {
      const res = await fetch(`${apiBase()}/api/pilot/video/review-link`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ video_session_id: videoId }),
      });
      const data = (await res.json().catch(() => ({}))) as { url?: string; title?: string; error?: string };
      if (!res.ok || !data.url) throw new Error(data.error ?? `Could not open video (${res.status})`);
      setActiveVideo({ url: data.url, title: data.title ?? title });
      // Recorded only here, after the link actually resolved -- a fetch that
      // failed is not an inspection, and it must not unlock Release.
      setPreviewedVideoIds((current) => new Set(current).add(videoId));
      setVideoError('');
    } catch (err) {
      setVideoError(err instanceof Error ? err.message : 'Failed to open video for review');
    } finally {
      setPreviewingVideoId(null);
    }
  };

  const releaseVideo = async (videoId: string) => {
    // Release is the irreversible direction: it makes footage of a minor
    // playable for the athlete and their guardians, and nothing on this page
    // puts it back in quarantine. The reversible half of this control -- the
    // preview -- carries no confirm, for the same reason the portrait review
    // only confirms the reject.
    const confirmed = window.confirm(
      'Release this video? A clip of one athlete with no tags becomes playable for that athlete and their guardians. A team clip, or a sparring or bout clip with tagged athletes, can be watched by staff only. This page cannot put it back.',
    );
    if (!confirmed) return;

    setReleasingVideoId(videoId);
    try {
      const res = await fetch(`${apiBase()}/api/pilot/video/${videoId}/release`, {
        credentials: 'include',
        method: 'POST',
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error ?? `Release failed (${res.status})`);
      }
      setVideoError('');
      loadVideos();
    } catch (err) {
      setVideoError(err instanceof Error ? err.message : 'Release failed.');
    } finally {
      setReleasingVideoId(null);
    }
  };

  const openVideo = async (videoId: string) => {
    setLoadingVideoId(videoId);
    try {
      const res = await fetch(`${apiBase()}/api/pilot/video/${videoId}`, { credentials: 'include' });
      if (!res.ok) throw new Error(await openVideoRefusal(res));
      const data = (await res.json()) as { stream_url: string; title: string };
      setActiveVideo({ url: data.stream_url, title: data.title });
    } catch (err) {
      setVideoError(err instanceof Error ? err.message : 'Failed to open video');
    } finally {
      setLoadingVideoId(null);
    }
  };

  // R3128-03: both notes sections say when notes may be held for a pose draft, this page's own makes among them (5-C).
  const ownHeld = (prefix: string) => !notesHeldBack && !proposalsUnread && Object.keys(heldByDraft).some((key) => key.startsWith(prefix));
  const ownLines = [...(ownHeld(SENDING_KEY) ? [SENDING_LINE] : []), ...(ownHeld(MAYBE_KEY) ? [MAYBE_LINE] : [])];
  const poseDraftNote = poseDraftLine || ownLines.length > 0 ? (
    <div data-surface="kiosk" className="mt-[var(--s3)]">
      {poseDraftLine ? <p className="t-body text-[color:var(--bone-300)]">{poseDraftLine}</p> : null}
      {ownLines.map((line) => <p key={line} className="t-body text-[color:var(--bone-300)]">{line}</p>)}
      {/* An unreadable list's retry is the reader's own; this one is for the notes held back. */}
      {notesHeldBack === 'failed' ? (
        <button type="button" onClick={() => loadPoseDrafts()} className="btn btn--tap mt-[var(--s2)]">
          Read pose drafts again
        </button>
      ) : null}
    </div>
  ) : null;

  return (
    <RoleStandaloneView roleLabel="Coach Workspace" routeLabel="/coach/video-analysis" allowedRoles={['coach', 'admin']} showShellHeader={false} room="floor">
      <div className={wear('space-y-[var(--s5)]', s.room)}>
        <header className={wear('mat-leather rounded-[var(--r-lg)] p-[var(--s5)]', activeVideo ? `${s.top} ${s.lit}` : s.top)}>
          {rebuilt ? <Projector /> : null}
          <p className="t-eyebrow">Video Analysis</p>
          <h1 className="t-command mt-[var(--s3)] text-[length:var(--t-xl)]">Video Analysis</h1>
          <ClusterNav cluster="film" />
          <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
            Upload session footage and review athlete film. An upload is held until you release it, and only then can it
            be played. A released video can be sent for Film Study -- a vision-based observation that waits for your
            review below before it touches any athlete record. Per-skill scoring (punch detection, footwork, and the
            rest) is parked and not scheduled.
          </p>
        </header>

        {activeVideo ? (
          <section className={wear('frame', s.screen)}>
            {rebuilt ? null : (
              <>
                <div className="rivet rivet--tl" />
                <div className="rivet rivet--tr" />
                <div className="rivet rivet--bl" />
                <div className="rivet rivet--br" />
              </>
            )}
            <div className={wear('frame-in mat-leather p-[var(--s4)]', s.pulled)}>
              <div className={wear('flex items-center justify-between gap-[var(--s3)]', s.roller)} data-paper={paper}>
                <h2 className={small}>{activeVideo.title}</h2>
                <button onClick={() => setActiveVideo(null)} className="btn btn--ghost">Close</button>
              </div>
              <video className={wear('mt-[var(--s3)] w-full max-h-[480px] rounded-[var(--r-sm)] bg-[var(--hide-950)]', s.picture)} src={activeVideo.url} controls>
                <track kind="captions" />
              </video>
            </div>
          </section>
        ) : null}
        {/* The screen with nothing on it: a drawing, with nothing to say or press, and only where there is room for it. */}
        {rebuilt && !activeVideo ? <div className={`${s.screen} ${s.blank}`} aria-hidden="true"><i /></div> : null}

        <div className={wear('grid gap-[var(--s5)] lg:grid-cols-2', s.beside)}>
          <section className={wear('mat-leather rounded-[var(--r-lg)] p-[var(--s4)]', s.ticket)} data-paper={paper}>
            <h2 className={small}>Upload Session Footage</h2>
            {/* Recording is a LINK, not a button that opens a recorder here.
                Permissions-Policy is a per-response header and this document
                is served with camera=(), so no control on this page could ever
                open a camera. The recorder is its own document and is one of
                only two granted the capability. */}
            {/* WHERE THE FOOTAGE GOES, SAID BEFORE THE CONTROL. Teaching
                Shadow and reviewing an athlete are separate destinations with
                no promotion path between them, so a coach has to choose before
                pressing record rather than discover afterwards that the
                footage cannot be moved. */}
            <p className="t-body mt-[var(--s3)]">
              For coaching review of an athlete. Media recorded here stays in Film Study and cannot be moved
              into Teach Shadow.
            </p>
            <p className="t-body mt-[var(--s3)]">
              {/* A plain anchor, so the recorder is served its own document
                  and with it the camera grant. See components/cameraDocuments.ts. */}
              <a href="/coach/video-analysis/capture" className="btn">Record for Film Study</a>
            </p>
            <p className="t-body mt-[var(--s3)]">
              <a href="/teach-shadow/capture" className={wear('underline', s.other)}>
                Recording an example to teach Shadow instead?
              </a>
            </p>
            <p className="t-body mt-[var(--s3)]">Or choose an existing file:</p>
            <form onSubmit={(e) => { void handleUpload(e); }} className="mt-[var(--s3)] space-y-[var(--s3)]">
              <div className="field">
                <label htmlFor="video-file" className="t-label">Video File (MP4, MOV, AVI, WebM, MPEG — interim max 50 MB)</label>
                <input id="video-file" ref={fileInputRef} type="file" accept="video/*" className="input file:border-0 file:rounded-[var(--r-sm)] file:bg-[var(--hide-700)] file:text-[color:var(--brass-300)] file:font-mono file:text-[length:var(--t-xs)]" />
              </div>
              <div className="field">
                <label htmlFor="upload-title" className="t-label">Title</label>
                <input id="upload-title" type="text" value={uploadTitle} onChange={(e) => setUploadTitle(e.target.value)} placeholder="e.g. Sparring Round 3 — July 16" className="input" />
              </div>
              <div className="field">
                <label htmlFor="upload-athlete" className="t-label">Athlete (optional)</label>
                <select id="upload-athlete" className="select" value={uploadAthleteId}
                  onChange={(e) => setUploadAthleteId(e.target.value)}>
                  <option value="">Not linked to one athlete…</option>
                  {athletes.map((athlete) => (
                    <option key={athlete.athlete_id} value={athlete.athlete_id}>{athlete.full_name}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="upload-notes" className="t-label">Notes</label>
                <textarea id="upload-notes" value={uploadNotes} onChange={(e) => setUploadNotes(e.target.value)} rows={2} placeholder="Coaching context, drill type, focus area..." className="textarea" />
              </div>
              <button type="submit" disabled={uploading} className="btn disabled:opacity-50">
                {uploading ? 'Uploading...' : 'Upload Video'}
              </button>
              {uploadStatus ? <p className="t-data text-[color:var(--bone-300)]">{uploadStatus}</p> : null}
            </form>
          </section>

          <section className={wear('mat-leather rounded-[var(--r-lg)] p-[var(--s4)]', s.tape)} data-paper={paper}>
            <h2 className={small}>SHADOW Observation Stream</h2>
            <div className={wear('mt-[var(--s3)] space-y-[var(--s3)] max-h-72 overflow-y-auto', s.printed)}>
              {observationError ? <p className="text-[length:var(--t-xs)] text-[var(--restricted-ink)]">{observationError}</p> : null}
              {!observationError && observations.length === 0 ? <p className="t-muted text-[color:var(--bone-300)]">No observations available.</p> : null}
              {observations.slice(0, 8).map((item) => (
                <div key={item.id} className={wear('rounded-[var(--r-sm)] border border-[color:rgb(var(--brass-400-rgb)_/_.18)] bg-[rgba(0,0,0,.28)] p-[var(--s3)]', s.said)}>
                  <p className="text-[length:var(--t-xs)] font-semibold text-[color:var(--bone-200)]">{item.label}</p>
                  <p className="text-[length:var(--t-xs)] text-[color:var(--bone-300)]">Source: {item.source} · {item.review_state}</p>
                </div>
              ))}
            </div>
          </section>
        </div>

        <section className={wear('mat-leather rounded-[var(--r-lg)] p-[var(--s4)]', s.table)}>
          <h2 ref={footageHeadingRef} tabIndex={-1} className={small}>Session footage</h2>
          {videoError ? <p className="mt-[var(--s3)] text-[length:var(--t-xs)] text-[var(--restricted-ink)]">{videoError}</p> : null}
          {!videoError && videos.length === 0 ? (
            <p className="t-muted mt-[var(--s3)] text-[color:var(--bone-300)]">No videos uploaded yet.</p>
          ) : (
            <div ref={footageListRef} className={wear('mt-[var(--s3)] space-y-[var(--s3)]', s.cans)}>
              {videos.map((v) => (
                <div key={v.video_session_id} data-row-key={v.video_session_id} tabIndex={-1} data-paper={paper}
                  className={wear('mat-leather--raised flex flex-wrap items-center justify-between gap-[var(--s3)] rounded-[var(--r-md)] p-[var(--s3)]', v.status === 'quarantined' ? `${s.can} ${s.sealed}` : v.status === 'ready' ? `${s.can} ${s.open}` : s.can)}>
                  <div>
                    <div className="flex flex-wrap items-center gap-[var(--s3)]">
                      <p className={wear('text-[length:var(--t-sm)] font-semibold text-[color:var(--bone-100)]', s.name)}>{v.title}</p>
                      {v.status === 'quarantined' ? (
                        <span className="badge badge--restricted"><i>▲</i>Held for review</span>
                      ) : v.status === 'ready' ? (
                        <span className="badge badge--cleared"><i>✓</i>Released</span>
                      ) : (
                        <span className="badge badge--monitor"><i>◉</i>{v.status}</span>
                      )}
                    </div>
                    <p className="t-data mt-[var(--s2)] text-[color:var(--bone-300)]">
                      {v.file_name} · {formatBytes(v.file_size_bytes)}
                      {v.athlete_id ? ` · Athlete: ${athleteLabel(v.athlete_id)}` : ''}
                    </p>
                    <p className="t-data mt-[var(--s1)] text-[color:var(--bone-400)]">{formatGymStamp(v.created_at)}</p>
                    {v.notes ? (
                      <p className="t-body mt-[var(--s2)] whitespace-pre-wrap text-[color:var(--bone-100)]" data-testid={`upload-note-${v.video_session_id}`}>{v.notes}</p>
                    ) : null}
                    {v.status === 'quarantined' ? (
                      <p className="t-muted mt-[var(--s2)] text-[color:var(--bone-300)]">
                        {canRelease(v)
                          ? 'Held for review. Release it to let people watch it: the athlete and their guardians for a one-athlete clip with no tags, staff only for a team clip or a tagged sparring or bout clip.'
                          : 'Held for review by the coach who uploaded it.'}
                      </p>
                    ) : null}
                    {/* Law 3: the gate greys the Release button out, and grey
                        is only colour. The requirement has to be readable as
                        words too, or a reviewer is left guessing why the
                        control in front of them does nothing. */}
                    {canRelease(v) && !previewedVideoIds.has(v.video_session_id) ? (
                      <p className="t-muted mt-[var(--s2)] text-[color:var(--bone-300)]">
                        Watch it first — Release stays unavailable until you have opened this video for review.
                      </p>
                    ) : null}
                    {filmStudyJobs[v.video_session_id] ? (
                      <p className="t-muted mt-[var(--s2)] text-[color:var(--bone-300)]" data-testid={`film-study-status-${v.video_session_id}`}>
                        {FILM_STUDY_CONSENT_SENTENCES.has(filmStudyJobs[v.video_session_id].message)
                          ? filmStudyJobs[v.video_session_id].message
                          : `Film Study: ${filmStudyJobs[v.video_session_id].message}`}
                      </p>
                    ) : null}
                  </div>
                  <div className={wear('flex shrink-0 items-center gap-[var(--s3)]', s.presses)}>
                    {canRelease(v) ? (
                      <>
                        <button onClick={() => { void previewForRelease(v.video_session_id, v.title); }} disabled={previewingVideoId === v.video_session_id} className="btn btn--ghost disabled:opacity-50">
                          {previewingVideoId === v.video_session_id ? 'Opening...' : 'Watch first'}
                        </button>
                        <button onClick={() => { void releaseVideo(v.video_session_id); }} disabled={releasingVideoId === v.video_session_id || !previewedVideoIds.has(v.video_session_id)} className="btn disabled:opacity-50">
                          {releasingVideoId === v.video_session_id ? 'Releasing...' : 'Release'}
                        </button>
                      </>
                    ) : null}
                    <button onClick={() => { void openVideo(v.video_session_id); }} disabled={v.status !== 'ready' || loadingVideoId === v.video_session_id} className="btn btn--ghost disabled:opacity-50">
                      {v.status !== 'ready' ? 'Not released' : loadingVideoId === v.video_session_id ? 'Loading...' : 'Play'}
                    </button>
                    {v.status === 'ready' ? (
                      <button
                        onClick={() => { void requestFilmStudy(v.video_session_id); }}
                        disabled={['requesting', 'queued', 'processing'].includes(filmStudyJobs[v.video_session_id]?.status ?? '')}
                        className="btn btn--ghost disabled:opacity-50"
                      >
                        {filmStudyJobs[v.video_session_id]?.status === 'requesting'
                          ? 'Requesting...'
                          : ['queued', 'processing'].includes(filmStudyJobs[v.video_session_id]?.status ?? '')
                            ? 'Analyzing...'
                            : 'Request Film Study'}
                      </button>
                    ) : null}
                    <button
                      onClick={() => setTaggingVideoId(taggingVideoId === v.video_session_id ? null : v.video_session_id)}
                      aria-expanded={taggingVideoId === v.video_session_id}
                      className="btn btn--ghost"
                    >
                      {taggingVideoId === v.video_session_id ? 'Close tags' : 'Tags'}
                    </button>
                  </div>
                  {taggingVideoId === v.video_session_id ? (
                    <ClipTagsPanel videoId={v.video_session_id} athletes={athletes} clipAthleteId={v.athlete_id} onTagsChanged={() => setClipTagsVersion((n) => n + 1)} />
                  ) : null}
                </div>
              ))}
            </div>
          )}
          {/* The list is cut: say so, and offer the older clips. A failed
              older page keeps the clips already shown. */}
          {!videosUnreadable && videos.length > 0 && videosMore ? (
            <div className="mt-[var(--s3)]" data-testid="videos-cut">
              <p className="t-muted text-[color:var(--bone-300)]">
                Showing the newest {videos.length} videos. Older videos are not listed until you show them.
              </p>
              {olderVideosFailed ? <p className="alert-msg" role="alert">Could not load older videos.</p> : null}
              <button type="button" className="btn btn--ghost mt-[var(--s2)] min-h-[var(--tap)]" aria-disabled={olderVideosLoading} onClick={() => { void showOlderVideos(); }}>
                {olderVideosLoading ? 'Loading…' : olderVideosFailed ? 'Try again' : 'Show older'}
              </button>
            </div>
          ) : null}
        </section>

        <div className={rebuilt ? s.tagged : undefined}><TaggedClipsList athletes={athletes} refreshKey={clipTagsVersion} /></div>

        {/* How often this gym's coaches have accepted what the model proposed.
            Sits ABOVE the queue on purpose: a coach about to spend twenty
            minutes clearing proposals should know first whether the last
            hundred were worth clearing. Every figure comes from verdicts
            coaches already gave -- nothing here is a benchmark borrowed from
            somebody else's gym, and nothing here says anything about an
            athlete. It measures the model. */}
        <section className={wear('mat-leather rounded-[var(--r-lg)] p-[var(--s4)]', s.slip)} data-paper={paper}>
          {/* Named for what is actually measured. "How often this model is
              right" would be a correctness claim, and no verdict in this table
              establishes correctness -- a coach can accept a wrong proposal or
              reject a right one. Agreement is what was recorded, so agreement
              is what the heading says. */}
          <h2 className={small}>How Often Coaches Accept This Model</h2>
          {validationError ? (
            <p className="mt-[var(--s3)] text-[length:var(--t-xs)] text-[var(--restricted-ink)]">{validationError}</p>
          ) : validation === null ? (
            <p className="t-muted mt-[var(--s3)] text-[color:var(--bone-300)]">Loading...</p>
          ) : (
            <>
              <p className="t-body mt-[var(--s2)] text-[color:var(--bone-100)]" data-testid="film-study-validation-summary">
                {validationSummary}
              </p>
              <p className="t-muted mt-[var(--s2)] text-[color:var(--bone-400)]">
                Measured from this gym&apos;s own accept/reject verdicts, not from a published benchmark. It rates the
                model, never an athlete.
              </p>

              {validation.byDeployment.length > 0 && (
                <ul className="mt-[var(--s3)] space-y-[var(--s2)]">
                  {validation.byDeployment.map((d) => (
                    <li
                      key={d.modelDeployment}
                      className={wear('mat-leather--raised rounded-[var(--r-md)] p-[var(--s3)]', s.line)}
                    >
                      <p className="t-data text-[color:var(--bone-300)]">{d.modelDeployment}</p>
                      <p className="mt-[var(--s1)] text-[length:var(--t-sm)] text-[color:var(--bone-100)]">
                        {/* The rate never appears without the sample it came
                            from, and is withheld entirely below the floor
                            rather than computed from a handful of reviews. */}
                        {d.acceptRateDisplay === null
                          ? `${d.acceptedCount} accepted of ${d.reviewedCount} reviewed — too few to state a rate (${validation.minimumReviewed} needed).`
                          : `${d.acceptRateDisplay} accepted (${d.acceptedCount} of ${d.reviewedCount} reviewed)`}
                        {d.meanFramesAnalyzed === null ? '' : ` · ${d.meanFramesAnalyzed} frames avg`}
                      </p>
                      {d.pendingCount > 0 && (
                        <p className="t-data mt-[var(--s1)] text-[color:var(--bone-400)]">
                          {d.pendingCount} still waiting on a coach
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </section>

        {/* 5-A2: the gym's pose drafts, read blind; any change asks for the list again. */}
        {poseDrafts && poseDrafts.kind !== 'not_here' ? (
          <PoseDraftReader
            list={poseDrafts}
            athleteName={(athleteId) => athletes.find((athlete) => athlete.athlete_id === athleteId)?.full_name ?? null}
            onChanged={loadPoseDrafts}
            clipRefusal={openVideoRefusal}
            mayWithdraw={draftAdmin}
            make={draftAdmin ? <PoseDraftMake athletes={athletes} videos={videos} onMake={holdMake} /> : null}
          />
        ) : null}

        <section className={wear('mat-leather rounded-[var(--r-lg)] p-[var(--s4)]', s.clipboard)}>
          <h2 className={small}>Film Study Review Queue</h2>
          <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
            A vision observation about an athlete never touches their record on its own -- it lands here first, and
            only a human verdict settles it.
          </p>
          {proposalsError ? <p className="mt-[var(--s3)] text-[length:var(--t-xs)] text-[var(--restricted-ink)]">{proposalsError}</p> : null}
          {proposals.length > 0 && complianceRulesError ? (
            <p className="t-muted mt-[var(--s3)] text-[color:var(--bone-300)]">{complianceRulesError}</p>
          ) : null}
          {proposals.length > 0 && complianceRules !== null && complianceRules.length === 0 ? (
            <p className="t-muted mt-[var(--s3)] text-[color:var(--bone-300)]">
              This gym has no active compliance rules, so there is nothing to escalate an observation under.
            </p>
          ) : null}
          {/* The queue holds only athletes this reader may reach (the proposals
              GET filters by athlete access), while the accept-rate line above
              counts the whole gym's outstanding proposals. The empty state
              names its scope, so the two cannot read as a contradiction. */}
          {poseDraftNote}
          {notesHeldBack ? null : !proposalsError && !proposalsUnread && proposals.length === 0 ? (
            <p className="t-muted mt-[var(--s3)] text-[color:var(--bone-300)]">
              No Film Study observations awaiting review for athletes you can see.
            </p>
          ) : (
            <div className={wear('mt-[var(--s3)] space-y-[var(--s3)]', s.forms)}>
              {proposals.map((p) => (
                <div key={p.proposal_id} data-paper={paper} className={wear('mat-leather--raised rounded-[var(--r-md)] p-[var(--s3)]', s.form)}>
                  <p className="t-data text-[color:var(--bone-300)]">
                    {p.origin === 'coach_reported'
                      ? `Athlete: ${athleteLabel(p.athlete_id)} · reported by a coach — the model did not propose this`
                      : `Athlete: ${athleteLabel(p.athlete_id)} · ${p.frames_analyzed} frame(s)`}
                  </p>
                  <p className="mt-[var(--s2)] text-[length:var(--t-sm)] text-[color:var(--bone-100)]">{p.observation_text}</p>
                  {/* The model's original is never overwritten, so both readings
                      stay side by side: what it proposed, and what the coach has
                      made of it so far. */}
                  {p.corrected_observation_text ? (
                    <>
                      <p className="t-data mt-[var(--s2)] text-[color:var(--bone-400)]">
                        Corrected to:
                      </p>
                      <p className="text-[length:var(--t-sm)] text-[color:var(--bone-100)]">
                        {p.corrected_observation_text}
                      </p>
                    </>
                  ) : null}
                  <p className="t-data mt-[var(--s1)] text-[color:var(--bone-400)]">
                    {formatGymStamp(p.created_at)}
                    {p.review_state === 'corrected' ? ' · being reworked — correct again, or accept once it reads right' : ''}
                  </p>
                  <div className="field mt-[var(--s3)]">
                    <label htmlFor={`correction-${p.proposal_id}`} className="t-data text-[color:var(--bone-400)]">
                      Corrected observation (only needed if you are correcting)
                    </label>
                    <textarea
                      id={`correction-${p.proposal_id}`}
                      value={correctionDrafts[p.proposal_id] ?? ''}
                      onChange={(e) => {
                        const { value } = e.target;
                        setCorrectionDrafts((current) => ({ ...current, [p.proposal_id]: value }));
                      }}
                      rows={2}
                      placeholder="Reword what the model got nearly right..."
                      className="textarea"
                    />
                  </div>
                  {escalationsFor(p).length > 0 ? (
                    <p className="t-data mt-[var(--s3)] text-[color:var(--bone-300)]">
                      Filed as a compliance violation under{' '}
                      {escalationsFor(p)
                        .map((filing) => `\u201c${filing.rule_name ?? 'a compliance rule'}\u201d${filing.severity ? ` (${filing.severity})` : ''}`)
                        .join(', ')}
                      . This observation still needs its own verdict.
                    </p>
                  ) : complianceRules && complianceRules.length > 0 ? (
                    <div className="field mt-[var(--s3)]">
                      <label htmlFor={`compliance-rule-${p.proposal_id}`} className="t-data text-[color:var(--bone-400)]">
                        Compliance rule this breaks (only needed if you are escalating)
                      </label>
                      <select
                        id={`compliance-rule-${p.proposal_id}`}
                        className="select"
                        value={escalationRuleDrafts[p.proposal_id] ?? ''}
                        onChange={(e) => {
                          const { value } = e.target;
                          setEscalationRuleDrafts((current) => ({ ...current, [p.proposal_id]: value }));
                        }}
                      >
                        <option value="">Select a rule…</option>
                        {complianceRules.map((rule) => (
                          <option key={rule.rule_id} value={rule.rule_id}>{rule.rule_name} · {rule.severity}</option>
                        ))}
                      </select>
                    </div>
                  ) : null}
                  <div className="mt-[var(--s3)] flex flex-wrap gap-[var(--s3)]">
                    <button
                      onClick={() => { void resolveProposal(p, 'accepted'); }}
                      disabled={resolvingProposalId === p.proposal_id}
                      className="btn disabled:opacity-50"
                    >
                      {resolvingProposalId === p.proposal_id ? 'Recording...' : 'Accept'}
                    </button>
                    {/* The third exit: rejection used to be the only thing a
                        coach who was nearly in agreement could reach, and it
                        threw away what they knew. */}
                    <button
                      onClick={() => { void resolveProposal(p, 'corrected'); }}
                      disabled={resolvingProposalId === p.proposal_id}
                      className="btn btn--ghost disabled:opacity-50"
                    >
                      {resolvingProposalId === p.proposal_id ? 'Recording...' : 'Correct'}
                    </button>
                    <button
                      onClick={() => { void resolveProposal(p, 'rejected'); }}
                      disabled={resolvingProposalId === p.proposal_id}
                      className="btn btn--ghost disabled:opacity-50"
                    >
                      {resolvingProposalId === p.proposal_id ? 'Recording...' : 'Reject'}
                    </button>
                    {/* Filing is not a verdict, so it sits beside the three
                        exits rather than replacing any of them. */}
                    {complianceRules && complianceRules.length > 0 && escalationsFor(p).length === 0 ? (
                      <button
                        onClick={() => { void escalateProposal(p); }}
                        disabled={escalatingProposalId === p.proposal_id || resolvingProposalId === p.proposal_id}
                        className="btn btn--ghost disabled:opacity-50"
                      >
                        {escalatingProposalId === p.proposal_id ? 'Filing...' : 'Escalate to Compliance'}
                      </button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* The notes a coach accepted, readable again (23C-F4). The coach's
            wording where one was carried forward, else the original. */}
        <section className={wear('mat-leather rounded-[var(--r-lg)] p-[var(--s4)]', s.spike)} aria-labelledby="accepted-film-study-heading">
          <h2 id="accepted-film-study-heading" className={small}>Accepted Film Study notes</h2>
          {poseDraftNote}
          {proposalsError || proposalsUnread || notesHeldBack ? null : acceptedProposals.length === 0 ? (
            <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">No accepted notes yet for athletes you can see.</p>
          ) : (
            <ul className={wear('mt-[var(--s3)] list-none space-y-[var(--s3)] p-0', s.needle)}>
              {acceptedProposals.map((p) => (
                <li key={p.proposal_id} data-paper={paper} className={wear('mat-leather--raised rounded-[var(--r-md)] p-[var(--s3)]', s.kept)}>
                  <p className="t-data text-[color:var(--bone-300)]">
                    Athlete: {athleteLabel(p.athlete_id)}
                    {videos.find((v) => v.video_session_id === p.video_session_id)?.title
                      ? ` · ${videos.find((v) => v.video_session_id === p.video_session_id)?.title}`
                      : ''}
                  </p>
                  <p className="mt-[var(--s2)] text-[length:var(--t-sm)] text-[color:var(--bone-100)]">
                    {p.corrected_observation_text ?? p.observation_text}
                  </p>
                  <p className="t-data mt-[var(--s1)] text-[color:var(--bone-400)]">{formatGymStamp(p.created_at)}</p>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className={wear('mat-leather rounded-[var(--r-lg)] p-[var(--s4)]', s.card)} data-paper={paper}>
          <h2 className={small}>Record Something The Model Missed</h2>
          <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
            The queue above only ever shows what Film Study proposed, so it cannot see what Film Study failed to
            say. If you watched a clip and the model said nothing about something that mattered, record it here.
            It joins the review queue like any other observation and waits for a verdict.
          </p>
          <div className="mt-[var(--s3)] grid gap-[var(--s3)] sm:grid-cols-2">
            <div className="field">
              <label htmlFor="missed-athlete" className="t-data text-[color:var(--bone-400)]">Athlete</label>
              <select id="missed-athlete" className="select" value={missedAthleteId}
                onChange={(e) => setMissedAthleteId(e.target.value)}>
                <option value="">Choose an athlete</option>
                {athletes.map((athlete) => (
                  <option key={athlete.athlete_id} value={athlete.athlete_id}>{athlete.full_name}</option>
                ))}
              </select>
            </div>
            {/* The video is picked from the library this page already loaded,
                not typed. There is no roster-style read to hang a picker on --
                the videos in state ARE the org's video sessions -- and an
                observation is only ever about footage the coach just watched
                here, so the list is exactly the right set. Titles repeat
                across sessions, hence the file name beside each one. */}
            <div className="field">
              <label htmlFor="missed-video" className="t-data text-[color:var(--bone-400)]">Video session</label>
              <select id="missed-video" className="select" value={missedVideoSessionId}
                onChange={(e) => setMissedVideoSessionId(e.target.value)}>
                <option value="">Select a video…</option>
                {videos.map((v) => (
                  <option key={v.video_session_id} value={v.video_session_id}>{v.title} · {v.file_name}</option>
                ))}
              </select>
              {/* A failed read is not an empty library. */}
              {videosUnreadable ? (
                <p className="t-muted mt-[var(--s2)] text-[color:var(--bone-300)]" data-testid="missed-video-unreadable">
                  The video library could not be read, so this cannot say whether there is footage to record against.
                </p>
              ) : videos.length === 0 ? (
                <p className="t-muted mt-[var(--s2)] text-[color:var(--bone-300)]">
                  No videos in the library yet, so there is nothing to record an observation against.
                </p>
              ) : videosMore ? (
                <p className="t-muted mt-[var(--s2)] text-[color:var(--bone-300)]" data-testid="missed-video-cut">
                  Only the newest {videos.length} videos are listed. Show older under Session footage to pick an older one.
                </p>
              ) : null}
            </div>
          </div>
          <div className="field mt-[var(--s3)]">
            <label htmlFor="missed-observation" className="t-data text-[color:var(--bone-400)]">
              What did you see that the model did not raise?
            </label>
            <textarea
              id="missed-observation"
              value={missedObservation}
              onChange={(e) => setMissedObservation(e.target.value)}
              rows={3}
              placeholder="Describe what you observed, in the same terms you would use with the athlete..."
              className="textarea"
            />
          </div>
          {missedError ? (
            <p className="mt-[var(--s3)] text-[length:var(--t-xs)] text-[var(--restricted-ink)]">{missedError}</p>
          ) : null}
          <div className="mt-[var(--s3)]">
            <button
              onClick={() => { void submitMissedObservation(); }}
              disabled={missedSubmitting}
              className="btn disabled:opacity-50"
            >
              {missedSubmitting ? 'Recording...' : 'Add to review queue'}
            </button>
          </div>
        </section>

        <div className={wear('flex flex-wrap gap-[var(--s3)]', s.foot)}>
          <BackHome />
          <OperationsLink className="btn btn--ghost">
            Operations
          </OperationsLink>
        </div>
      </div>
    </RoleStandaloneView>
  );
}
