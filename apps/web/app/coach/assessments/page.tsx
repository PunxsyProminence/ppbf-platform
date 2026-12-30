'use client';

import { useCallback, useEffect, useEffectEvent, useRef, useState, type FormEvent, type ReactNode } from 'react';

import Link from 'next/link';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import { apiBase } from '@/lib/apiBase';
import { NOT_WRITTEN_YET, equipmentLabel } from '@/src/lib/drillPresentation';
import { formatGymDay } from '@/src/lib/gymTime';
import BackHome from '@/components/BackHome';
import AthleticismTestsPanel from '@/components/AthleticismTestsPanel';
import MobilityTestsPanel from '@/components/MobilityTestsPanel';
import ImportedTestsPanel, { type ImportedResultInfo, type ImportedTestInfo } from '@/components/ImportedTestsPanel';
import RetestTrainingPanel from '@/components/RetestTrainingPanel';
import { ASSESSMENTS_PAGE } from '@/components/athleteRecordPages';
import { takeArrivalAthlete } from '@/components/decisionLoopArrival';
import { useRereadOnReturn } from '@/components/useRereadOnReturn';
import { useRoomLook } from '@/components/look/roomLook';
import { useSaidInSight } from '@/components/useSaidInSight';
import { useUnderTheBar } from '@/components/useUnderTheBar';
import { clearOfTheBars } from '../class-plans/clearOfTheBars';
import s from './JudgesTable.module.css';

/*
 * Jump test and skill ratings for ONE athlete (map items 7-8).
 *
 * A coach picks an athlete, records a jump (countermovement height or broad
 * jump distance, best of three, in cm) and/or rates any of the twelve skill
 * families 1-5, and reads that athlete's own dated history back.
 *
 * WHAT THIS PAGE DOES NOT SHOW, on purpose: no total or average across skill
 * families, no ranking, no other athlete's numbers, no norm or "good/bad"
 * label. Each rating is one family on one date; each jump is one number on
 * one date. The 1-5 wording is Jason's (2026-10-04, option A).
 *
 * RETEST QUEUE (work order N7-01), headed "Open test and rating requests"
 * because a request may be a first test as well as a retest. The open
 * data-collection requests for the chosen athlete, from
 * GET /api/pilot/data-collection-requests, kept to the two kinds this page
 * records (a physical test, a skill rubric). Rows keep the
 * server's order (priority, then due date, then oldest first) and show the
 * stored due date as it is: the server gives no overdue flag, so this page
 * labels nothing overdue (N7-01-Q1, default C). Read-only: saving a jump here
 * does not close a request, so nothing here says it does.
 *
 * CLOSE REQUEST (TESTREC-1, D11: an AI decision under Jason's 2026-12-11 words, not his own
 * ruling). A request row offers "Close request" when this athlete has a saved result of the
 * request's own test. The coach picks the result; nothing is matched for them. The server
 * (PATCH data-collection-requests) refuses a result of another test or version.
 */

interface AuthorizedAthlete {
  athlete_id: string;
  full_name: string;
}

/** Filled: "Needs: X."; "none": "No equipment needed."; blank: "Equipment: Not written yet." (OD-2026-11-19-004). */
function equipmentLine(equipment: string): string {
  const label = equipmentLabel(equipment);
  if (label === 'No equipment needed') return `${label}.`;
  return `${label === NOT_WRITTEN_YET ? 'Equipment' : 'Needs'}: ${label}.`;
}

interface JumpProtocol {
  protocol_id: string;
  name: string;
  summary: string;
  equipment: string;
}

interface SkillFamily {
  skill_family_id: string;
  name: string;
}

interface RatingLevel {
  level: number;
  label: string;
  description: string;
}

interface HistoryEntry {
  assessment_id: string;
  protocol_id: string;
  /** ATHL-1: 'timed' entries are listed by AthleticismTestsPanel, not in the History section. */
  kind: 'jump' | 'skill_rating' | 'shuttle' | 'timed';
  administered_on: string;
  value: number;
  /** Shuttle only: the shuttle within the level in `value`. */
  shuttle?: number | null;
  skill_family_id: string | null;
  note: string;
}

/** One side of a pair from GET skill_ratings_went_back (skillRatingWentBack.ts). */
interface WentBackRating {
  assessment_id: string;
  level: number;
  label: string;
  administered_on: string;
  /** "you", a staff name, or a role word; never an account id. */
  rated_by: string;
}

interface WentBackPair {
  skill_family_id: string;
  skill_family_name: string;
  compared_with: 'rating_before' | 'same_rater_before';
  earlier: WentBackRating;
  newer: WentBackRating;
  /** SKREG-2b: marks on this pair, newest first. Absent when they could not be read. */
  reviews?: PairReview[];
}

/** One coach's mark that they reviewed a pair (skillRatingPairReviews.ts). */
interface PairReview {
  /** "you", a staff name, or a role word; never an account id. */
  reviewed_by: string;
  reviewed_at: string;
  note: string;
}

interface AssessmentPayload {
  jump_protocols: JumpProtocol[];
  /** The timed tests the Timed panel on this page records. */
  timed_protocols?: { protocol_id: string }[];
  skill_families: SkillFamily[];
  rating_levels: RatingLevel[];
  history: HistoryEntry[];
  history_truncated?: boolean;
  /** TESTREC-1 PR b: the three imported tests, this athlete's saved results of them (coach side only). */
  imported_tests?: ImportedTestInfo[];
  imported_results?: ImportedResultInfo[];
  imported_results_truncated?: boolean;
  imported_unavailable?: boolean;
  /** Absent with skill_ratings_went_back_unavailable when the server could not check. */
  skill_ratings_went_back?: WentBackPair[];
  skill_ratings_went_back_unavailable?: boolean;
  skill_rating_reviews_unavailable?: boolean;
}

type LoadState = 'idle' | 'loading' | 'loaded' | 'unavailable';

/** The fields of a DataCollectionRequestRow this page reads. */
interface RetestRequest {
  request_id: string;
  athlete_id: string | null;
  request_kind: string;
  prompt_text: string;
  capture_hint: string;
  due_on: string | null;
  priority: string;
  /** The test the request asks for; null when it names none. */
  protocol_id?: string | null;
  protocol_version?: number | null;
}

const RETEST_KINDS = new Set(['physical_test', 'skill_rubric']);
const SKILL_RATING_PREFIX = 'ppbf-skill-rating-';

export default function CoachAssessmentsPage() {
  // The judge's table in the new look (JudgesTable.module.css). The parts, their words and their order are the same.
  const table = useRoomLook('assessments') === 'new';
  const wear = (old: string, sheet: string) => (table ? sheet : old);
  const [room, setRoom] = useState<HTMLDivElement | null>(null);
  useUnderTheBar(table ? room : null);
  const [athletes, setAthletes] = useState<AuthorizedAthlete[]>([]);
  const [rosterState, setRosterState] = useState<'loading' | 'loaded' | 'unavailable'>('loading');
  const [athleteId, setAthleteId] = useState('');
  // Counts tests saved on this page, so the retest panel reads again (REREAD-1).
  const [retestRevision, setRetestRevision] = useState(0);
  const [data, setData] = useState<AssessmentPayload | null>(null);
  const [dataState, setDataState] = useState<LoadState>('idle');
  const [queue, setQueue] = useState<RetestRequest[]>([]);
  const [queueState, setQueueState] = useState<LoadState>('idle');

  const [jumpProtocol, setJumpProtocol] = useState('ppbf-jump-cmj-height');
  const [jumpValue, setJumpValue] = useState('');
  const [jumpDate, setJumpDate] = useState('');
  const [jumpNote, setJumpNote] = useState('');
  const [ratings, setRatings] = useState<Record<string, number>>({});
  const [ratingDate, setRatingDate] = useState('');
  const [ratingNote, setRatingNote] = useState('');
  // SKREG-2b: the one pair whose "Mark reviewed" note is open, and its draft.
  const [reviewing, setReviewing] = useState<string | null>(null);
  const [reviewNote, setReviewNote] = useState('');
  // The note as it stands now, read when its save finishes.
  const liveReviewNote = useRef(reviewNote);
  useEffect(() => { liveReviewNote.current = reviewNote; }, [reviewNote]);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  // TESTREC-1: the request whose "Close request" list is open, the result picked, and the outcome.
  const [closing, setClosing] = useState<string | null>(null);
  const [closePick, setClosePick] = useState('');
  const [closeBusy, setCloseBusy] = useState(false);
  const [closeError, setCloseError] = useState('');
  // Said once a request is closed: which version of the test the answering result was (32D-F2).
  const [closeNotice, setCloseNotice] = useState('');
  const closeSaid = useSaidInSight(table, closeNotice || closeError);
  const closeInFlight = useRef(false);

  // The athlete a link handed to this page (lane AS-11, CF-15; Passbook's
  // line): undefined until it is taken, once, on the first mount; then the id
  // until the roster answers, then null. The picker stays disabled until the
  // roster answers, so the coach cannot have chosen anyone before this runs.
  const arrivalAthleteRef = useRef<string | null | undefined>(undefined);
  // Chosen only if this page's own roster, which the server answers, lists
  // them; anything else opens the page with nobody chosen, as it always did.
  const openArrivingAthlete = useEffectEvent((items: AuthorizedAthlete[]) => {
    const arriving = arrivalAthleteRef.current;
    arrivalAthleteRef.current = null;
    if (arriving && items.some((athlete) => athlete.athlete_id === arriving)) selectAthlete(arriving);
  });

  useEffect(() => {
    if (arrivalAthleteRef.current === undefined) arrivalAthleteRef.current = takeArrivalAthlete(ASSESSMENTS_PAGE);
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/coach/athletes`, {
          method: 'GET',
          credentials: 'include',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('roster');
        const payload = (await response.json()) as { items?: AuthorizedAthlete[] };
        const items = payload.items ?? [];
        setAthletes(items);
        setRosterState('loaded');
        openArrivingAthlete(items);
      } catch (error) {
        if ((error as { name?: string }).name === 'AbortError') return;
        setAthletes([]);
        setRosterState('unavailable');
      }
    })();
    return () => controller.abort();
  }, []);

  // The athlete whose data is on screen. A response for anyone else (a slow
  // load for an athlete the coach has since switched away from) is dropped,
  // so one athlete's history can never render under another's name.
  const currentAthlete = useRef('');

  // Each history read is numbered too: only the newest for the chosen athlete may set state, so a
  // slow read begun before a save or a return never lands over the newer one (REREAD-4).
  const latestHistory = useRef(0);
  // The newest one's own answer. An older read that gives way to it says what it says, so "saved" is never said over a
  // list that the newer read could not bring.
  const newestHistory = useRef<Promise<boolean>>(Promise.resolve(true));
  // Non-quiet loads in flight. A return re-read waits its turn (skips) while one is, so it can
  // never supersede a first load and then fail, leaving the screen saying "unavailable".
  const loudLoads = useRef(0);

  /** `quiet` is a re-read on return: no loading state, and a failure keeps the history on screen. */
  const loadAthlete = useCallback((id: string, quiet = false): Promise<boolean> => {
    // TESTPANELS-2 (36-F7): a read for an athlete who is no longer chosen is not sent, takes no
    // number and touches no state.
    if (currentAthlete.current !== id) return Promise.resolve(false);
    if (!id) {
      setData(null);
      setDataState('idle');
      return Promise.resolve(true);
    }
    const request = ++latestHistory.current;
    if (!quiet) {
      loudLoads.current += 1;
      setDataState('loading');
    }
    const read = async () => {
      try {
        const response = await fetch(
          `${apiBase()}/api/pilot/coach/assessments?athlete_id=${encodeURIComponent(id)}`,
          { method: 'GET', credentials: 'include' },
        );
        if (!response.ok) throw new Error('assessments');
        const payload = (await response.json()) as AssessmentPayload;
        if (currentAthlete.current !== id) return false;
        // A newer read for this athlete is on its way and will show; this one is not a failure.
        if (latestHistory.current !== request) return newestHistory.current;
        setData(payload);
        setDataState('loaded');
        return true;
      } catch {
        if (currentAthlete.current !== id) return false;
        if (latestHistory.current !== request) return newestHistory.current;
        setDataState((state) => (quiet && state === 'loaded' ? state : 'unavailable'));
        return false;
      } finally {
        if (!quiet) loudLoads.current -= 1;
      }
    };
    newestHistory.current = read();
    return newestHistory.current;
  }, []);

  // Each queue load is numbered; only the latest may set state, so a late
  // answer to an earlier selection (even of the same athlete) is dropped.
  const latestQueue = useRef(0);

  const loadQueue = useCallback(async (id: string, quiet = false) => {
    // TESTPANELS-2 (36-F7): the same rule; this is checked before the read takes a number.
    if (currentAthlete.current !== id) return;
    const request = ++latestQueue.current;
    const stale = () => latestQueue.current !== request;
    if (!quiet) setQueue([]);
    if (!id) {
      setQueueState('idle');
      return;
    }
    if (!quiet) setQueueState('loading');
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/data-collection-requests?athlete_id=${encodeURIComponent(id)}`,
        { method: 'GET', credentials: 'include' },
      );
      if (stale()) return;
      if (!response.ok) throw new Error('queue');
      const payload = (await response.json()) as { requests?: RetestRequest[] };
      if (stale()) return;
      setQueue((payload.requests ?? []).filter((r) => r.athlete_id === id && RETEST_KINDS.has(r.request_kind)));
      setQueueState('loaded');
    } catch {
      if (stale()) return;
      setQueueState((state) => (quiet && state === 'loaded' ? state : 'unavailable'));
    }
  }, []);

  // The chosen athlete's history and open requests are read again when the screen comes back into
  // view (REREAD-4), so a test another coach saved shows without a reload. Drafts are untouched.
  const rereadChosen = useCallback(async () => {
    const id = currentAthlete.current;
    if (!id) return;
    // Only a return waits its turn. A read asked for by a save never does: what was saved after the
    // load in flight was begun may not be in its answer.
    await Promise.all([loudLoads.current > 0 ? undefined : loadAthlete(id, true), loadQueue(id, true)]);
  }, [loadAthlete, loadQueue]);
  useRereadOnReturn(rereadChosen);

  async function closeRequest(requestId: string) {
    if (!closePick || closeInFlight.current) return;
    const id = currentAthlete.current;
    closeInFlight.current = true;
    setCloseBusy(true);
    setCloseError('');
    setCloseNotice('');
    try {
      let response: Response;
      try {
        response = await fetch(`${apiBase()}/api/pilot/data-collection-requests`, {
          method: 'PATCH',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ request_id: requestId, resulting_assessment_id: closePick }),
        });
      } catch {
        // No answer came back: the server may have closed it. Read the list again, and say so.
        setClosing(null);
        setClosePick('');
        await loadQueue(id, true);
        throw new Error('No answer came back, so the request may or may not be closed. The list was read again.');
      }
      if (!response.ok) {
        // Only a 400 carries a message written for the coach (a result of another test or version).
        // Anything else is most often a request already closed elsewhere: read the list again.
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        if (response.status !== 400 || !payload.error) {
          setClosing(null);
          setClosePick('');
          await loadQueue(id, true);
          throw new Error('The request was not closed. It may already be closed; the list was read again.');
        }
        throw new Error(payload.error);
      }
      if (currentAthlete.current !== id) return;
      const answered = (data?.imported_results ?? []).find((i) => i.assessment_id === closePick);
      setCloseNotice(answered ? `Request closed with the version ${answered.protocol_version} result of ${formatGymDay(answered.administered_on) ?? answered.administered_on}.` : 'Request closed.');
      setClosing(null);
      setClosePick('');
      await loadQueue(id, true);
    } catch (error) {
      if (currentAthlete.current !== id) return;
      setCloseError(error instanceof Error && error.message ? error.message : 'The request was not closed.');
    } finally {
      closeInFlight.current = false;
      setCloseBusy(false);
    }
  }

  const bumpRetest = useCallback(() => setRetestRevision((count) => count + 1), []);

  function selectAthlete(id: string) {
    currentAthlete.current = id;
    setAthleteId(id);
    setData(null);
    // Every draft belongs to the athlete it was typed for.
    setClosing(null);
    setClosePick('');
    setCloseError('');
    setCloseNotice('');
    setJumpValue('');
    setJumpDate('');
    setJumpNote('');
    setRatings({});
    setRatingDate('');
    setRatingNote('');
    setReviewing(null);
    setReviewNote('');
    setMessage(null);
    void loadAthlete(id);
    void loadQueue(id);
  }

  /** Returns null when not saved, otherwise whether the history reload worked. */
  // A save that finishes after the coach has switched athlete must not touch
  // the new athlete's drafts or message: its result belongs to the old one.
  async function post(body: Record<string, unknown>): Promise<{ reloaded: boolean } | null> {
    const forAthlete = athleteId;
    const stillCurrent = () => currentAthlete.current === forAthlete;
    setSaving(true);
    setMessage(null);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/assessments`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ athlete_id: forAthlete, ...body }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        if (stillCurrent()) setMessage({ tone: 'error', text: payload.error ?? 'Not saved. Try again.' });
        return null;
      }
      if (!stillCurrent()) return null;
      setRetestRevision((count) => count + 1);
      const reloaded = await loadAthlete(forAthlete);
      // The table keeps its sheets, with what was tapped and typed on them; the slip says the list was not read again.
      if (!reloaded && !table && stillCurrent()) setData(null);
      return stillCurrent() ? { reloaded } : null;
    } catch {
      if (stillCurrent()) setMessage({ tone: 'error', text: 'Not saved: the server could not be reached.' });
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function submitJump(event: FormEvent) {
    event.preventDefault();
    const value = Number(jumpValue);
    if (!jumpValue || !Number.isFinite(value)) {
      setMessage({ tone: 'error', text: 'Enter the best result in centimetres.' });
      return;
    }
    const ok = await post({
      kind: 'jump',
      protocol_id: jumpProtocol,
      value_cm: value,
      administered_on: jumpDate || undefined,
      note: jumpNote,
    });
    if (ok) {
      // Here and below, only what was sent is cleared: anything tapped or typed while the save ran stays.
      setJumpValue((now) => (now === jumpValue ? '' : now));
      setJumpNote((now) => (now === jumpNote ? '' : now));
      setMessage({ tone: 'ok', text: ok.reloaded ? 'Jump saved.' : 'Jump saved. The history could not be reloaded; refresh to see it.' });
    }
  }

  async function submitRatings(event: FormEvent) {
    event.preventDefault();
    const entries = Object.entries(ratings).map(([skill_family_id, level]) => ({ skill_family_id, level }));
    if (entries.length === 0) {
      setMessage({ tone: 'error', text: 'Rate at least one skill family.' });
      return;
    }
    const ok = await post({
      kind: 'skill_ratings',
      ratings: entries,
      administered_on: ratingDate || undefined,
      note: ratingNote,
    });
    if (ok) {
      setRatings((now) => Object.fromEntries(Object.entries(now).filter(([family, level]) => ratings[family] !== level)));
      setRatingNote((now) => (now === ratingNote ? '' : now));
      const saved = `${entries.length} rating${entries.length === 1 ? '' : 's'} saved.`;
      setMessage({ tone: 'ok', text: ok.reloaded ? saved : `${saved} The history could not be reloaded; refresh to see it.` });
    }
  }

  async function submitReview(event: FormEvent, pair: WentBackPair) {
    event.preventDefault();
    const ok = await post({
      kind: 'skill_rating_pair_review',
      earlier_assessment_id: pair.earlier.assessment_id,
      newer_assessment_id: pair.newer.assessment_id,
      note: reviewNote,
    });
    if (ok) {
      if (liveReviewNote.current === reviewNote) {
        setReviewing(null);
        setReviewNote('');
      }
      setMessage({ tone: 'ok', text: ok.reloaded ? 'Marked reviewed.' : 'Marked reviewed. The list could not be reloaded; refresh to see it.' });
    }
  }

  function rate(familyId: string, level: string) {
    const next = { ...ratings };
    if (level) next[familyId] = Number(level);
    else delete next[familyId];
    setRatings(next);
  }

  const athleteName = athletes.find((a) => a.athlete_id === athleteId)?.full_name ?? '';
  const levelLabel = (level: number) => data?.rating_levels.find((l) => l.level === level)?.label ?? '';
  const day = (iso: string) => formatGymDay(iso) ?? iso;
  const rated = (r: WentBackRating) => `${r.level} ${r.label} on ${day(r.administered_on)} (${r.rated_by})`;
  const pairKey = (pair: WentBackPair) => `${pair.earlier.assessment_id}/${pair.newer.assessment_id}`;
  const reviewedBy = (r: PairReview) => `by ${r.reviewed_by} on ${day(r.reviewed_at)}`;

  /** What a request row says and offers about closing it (TESTREC-1). */
  function renderClose(r: RetestRequest) {
    if (!r.protocol_id) {
      return <span className="block t-body text-[color:var(--bone-300)]">This request names no test, so no result can be tied to it.</span>;
    }
    const recordedHere = !!data && (
      r.protocol_id.startsWith(SKILL_RATING_PREFIX)
      || data.jump_protocols.some((p) => p.protocol_id === r.protocol_id)
      || (data.timed_protocols ?? []).some((p) => p.protocol_id === r.protocol_id)
      || (data.imported_tests ?? []).some((t) => t.loaded && t.protocol_id === r.protocol_id)
    );
    const results: { id: string; on: string; text: string }[] = [
      ...(data?.history ?? []).filter((h) => h.protocol_id === r.protocol_id)
        .map((h) => ({ id: h.assessment_id, on: h.administered_on, text: String(h.value) })),
      // A result of any version of the same test answers the request (32D-F2); the version is shown.
      ...(data?.imported_results ?? [])
        .filter((i) => i.protocol_id === r.protocol_id)
        .map((i) => ({ id: i.assessment_id, on: i.administered_on, text: `${i.value} ${i.unit} (version ${i.protocol_version})` })),
    ];
    if (results.length === 0) {
      if (!data || dataState === 'unavailable') return null;
      return (
        <span className="block t-body text-[color:var(--bone-300)]">
          {!recordedHere
            ? 'This screen cannot close a request for this test yet.'
            : data.history_truncated || data.imported_results_truncated
              ? 'Older results are not shown here, so this screen cannot tell whether one was saved.'
              : 'Save the result first.'}
        </span>
      );
    }
    if (closing !== r.request_id) {
      return (
        <button type="button" className="btn btn--ghost min-h-[var(--tap)] mt-[var(--s2)]" onClick={() => { setClosing(r.request_id); setClosePick(''); setCloseError(''); }}>
          Close request
        </button>
      );
    }
    return (
      <fieldset className={wear('mt-[var(--s2)] space-y-[var(--s2)]', s.answers)}>
        <legend className="t-label">Which saved result answers this request?</legend>
        {results.map((h) => (
          <label key={h.id} className={wear('flex items-center gap-[var(--s2)]', s.pick)}>
            <input type="radio" name={`close-${r.request_id}`} value={h.id} checked={closePick === h.id} onChange={() => setClosePick(h.id)} />
            <span>{day(h.on)} · {h.text}</span>
          </label>
        ))}
        <div className="flex gap-[var(--s2)]">
          <button type="button" className="btn min-h-[var(--tap)]" disabled={!closePick || closeBusy} onClick={() => void closeRequest(r.request_id)}>
            {closeBusy ? 'Closing…' : 'Close request'}
          </button>
          <button type="button" className="btn btn--ghost min-h-[var(--tap)]" disabled={closeBusy} onClick={() => setClosing(null)}>Cancel</button>
        </div>
      </fieldset>
    );
  }

  // While a save's own re-read is out, and if it fails, the table keeps this athlete's sheets where they are: nothing
  // jumps, Tab goes on from the button that was pressed, and a number typed under Other physical tests is not thrown away.
  const sheets = dataState === 'loaded' || table;
  /** What a save answered. */
  const said = message && (
    <p
      role={message.tone === 'error' ? 'alert' : 'status'}
      className={`t-body ${message.tone === 'error' ? 'text-[color:var(--restricted-ink)]' : ''}${table ? ` ${s.said}` : ''}`}
    >
      {message.text}
    </p>
  );
  /** On the table what a save of the page's own answered lies by itself, in sight from whichever button was pressed, and only
      as far down as the page's own sheets go: a panel answers for itself, and one word never lies over the other. */
  const ownSheets = (parts: ReactNode) => (table ? athleteId && <div className={s.own}>{parts}</div> : parts);
  /** On the table a panel's form lies beside what was recorded with it. */
  const beside = (tool: string, panel: ReactNode) => (table ? <div className={`${s.pair} ${tool}`}>{panel}</div> : panel);

  return (
    <RoleStandaloneView
      roleLabel="Coach Workspace"
      routeLabel="/coach/assessments"
      allowedRoles={['coach', 'admin']}
      room="floor"
      showShellHeader={false}
    >
      <div ref={setRoom} id={table ? s.table : undefined} className={wear('space-y-[var(--s5)]', s.room)} onKeyUp={table ? clearOfTheBars : undefined}>
        <header className={wear('mat-leather rounded-[var(--r-lg)] p-[var(--s5)]', s.top)}>
          <p className="t-eyebrow">Testing</p>
          <h1 className="t-command mt-[var(--s3)] text-[length:var(--t-xl)]">Jump Test and Skill Ratings</h1>
          <div className="mt-[var(--s3)]"><BackHome /></div>
          <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
            Record one athlete&apos;s jump and your 1-5 rating for each skill family, and see their own
            history by date. Nothing here is added up, ranked or compared with anyone else.
          </p>
          <p className="t-body mt-[var(--s2)]">
            <Link href="/coach/test-day" className="underline">Test day: record the group&apos;s height, jumps and 20-m shuttle</Link>
          </p>
        </header>

        <section className={wear('mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]', `mat-leather ${s.who}`)}>
          <h2 className="t-eyebrow">Athlete</h2>
          <div className="field">
            <label htmlFor="assessAthlete" className="t-label">Which athlete</label>
            <select
              id="assessAthlete"
              value={athleteId}
              onChange={(event) => selectAthlete(event.target.value)}
              disabled={rosterState !== 'loaded' || athletes.length === 0}
              className="select"
            >
              <option value="">{rosterState === 'loading' ? 'Loading your athletes...' : 'Choose an athlete'}</option>
              {athletes.map((item) => (
                <option key={item.athlete_id} value={item.athlete_id}>{item.full_name}</option>
              ))}
            </select>
          </div>
          {rosterState === 'unavailable' && (
            <p role="alert" className="t-body text-[color:var(--restricted-ink)]">
              Your athletes could not be loaded. This is not a statement that you have none — reload and try again.
            </p>
          )}
          {rosterState === 'loaded' && athletes.length === 0 && (
            <p className="t-body text-[color:var(--bone-300)]">
              There are no active athletes in your gym yet.
            </p>
          )}
          {dataState === 'loading' && <p className="t-body">Loading…</p>}
          {dataState === 'unavailable' && (
            <p role="alert" className="t-body text-[color:var(--restricted-ink)]">
              This athlete&apos;s tests could not be loaded.
            </p>
          )}
          {!table && said}
        </section>
        {ownSheets(<>
        {table && said}

        {athleteId && queueState !== 'idle' && (
          <section className={wear('mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s3)]', `mat-leather ${s.asks}`)}>
            <h2 className="t-eyebrow">Open test and rating requests{athleteName ? ` for ${athleteName}` : ''}</h2>
            {queueState === 'loading' && <p className="t-body">Loading…</p>}
            {queueState === 'unavailable' && (
              <p role="alert" className="t-body text-[color:var(--restricted-ink)]">
                The open requests could not be loaded. Open requests may exist that are not shown here.
              </p>
            )}
            {queueState === 'loaded' && queue.length === 0 && (
              <p className="t-body text-[color:var(--bone-300)]">No open test or rating requests for this athlete.</p>
            )}
            {queueState === 'loaded' && queue.length > 0 && (
              <ol className="space-y-[var(--s2)]">
                {queue.map((r) => (
                  <li key={r.request_id}>
                    <span className="font-semibold">{r.prompt_text}</span>
                    <span className="block text-[length:var(--t-sm)] text-[color:var(--bone-300)]">
                      {r.due_on ? `Due ${day(r.due_on)}` : 'No due date'} · priority {r.priority}
                      {r.capture_hint ? ` · ${r.capture_hint}` : ''}
                    </span>
                    {renderClose(r)}
                  </li>
                ))}
              </ol>
            )}
            {closeNotice && <p ref={closeSaid} role="status" className="t-body">{closeNotice}</p>}
            {closeError && <p ref={closeSaid} role="alert" className="t-body text-[color:var(--restricted-ink)]">{closeError}</p>}
          </section>
        )}

        {athleteId && sheets && data && (
          <>
            <section className={wear('mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]', `mat-leather ${s.jump}`)}>
              <h2 className="t-eyebrow">Jump test{athleteName ? ` for ${athleteName}` : ''}</h2>
              <form onSubmit={submitJump} className="space-y-[var(--s4)]">
                <fieldset className={wear('space-y-[var(--s2)]', s.tests)}>
                  <legend className="t-label">Test</legend>
                  {data.jump_protocols.map((p) => (
                    <label key={p.protocol_id} className={wear('flex items-start gap-[var(--s2)]', s.pick)}>
                      <input
                        type="radio"
                        name="jumpProtocol"
                        value={p.protocol_id}
                        checked={jumpProtocol === p.protocol_id}
                        onChange={() => setJumpProtocol(p.protocol_id)}
                      />
                      <span>
                        <span className="font-semibold">{p.name}</span>
                        <span className="block text-[length:var(--t-sm)] text-[color:var(--bone-300)]">
                          {p.summary} {equipmentLine(p.equipment)}
                        </span>
                      </span>
                    </label>
                  ))}
                </fieldset>
                <div className="grid gap-[var(--s4)] sm:grid-cols-2">
                  <div className="field">
                    <label htmlFor="jumpValue" className="t-label">Best of 3 (cm)</label>
                    <input
                      id="jumpValue"
                      type="number"
                      inputMode="decimal"
                      step="0.1"
                      min="0"
                      value={jumpValue}
                      onChange={(event) => setJumpValue(event.target.value)}
                      className="input"
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="jumpDate" className="t-label">Test date (blank = today)</label>
                    <input
                      id="jumpDate"
                      type="date"
                      value={jumpDate}
                      onChange={(event) => setJumpDate(event.target.value)}
                      className="input"
                    />
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="jumpNote" className="t-label">Note (optional)</label>
                  <input
                    id="jumpNote"
                    value={jumpNote}
                    maxLength={500}
                    onChange={(event) => setJumpNote(event.target.value)}
                    className="input"
                    placeholder="App or mat used, conditions"
                  />
                </div>
                <button type="submit" className="btn" disabled={saving}>Save jump</button>
              </form>
            </section>

            <section className={wear('mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]', `mat-leather ${s.card}`)}>
              <h2 className="t-eyebrow">Skill ratings{athleteName ? ` for ${athleteName}` : ''}</h2>
              {/* SKREG-1: a newer rating lower than an earlier one, shown for the
                  coach to judge. Information only: no alert role, no colour state,
                  no count or score. An unchecked answer never reads as "none". */}
              {dataState !== 'unavailable' && (data.history.some((h) => h.kind === 'skill_rating')
                || data.history_truncated
                || (data.skill_ratings_went_back?.length ?? 0) > 0) && (
                <div data-testid="skill-ratings-went-back" className={wear('space-y-[var(--s2)]', s.lower)}>
                  <h3 className="t-label">Lower than an earlier rating</h3>
                  {Array.isArray(data.skill_ratings_went_back) ? (
                    data.skill_ratings_went_back.length === 0 ? (
                      <p className="t-body text-[color:var(--bone-300)]">
                        No skill&apos;s newest rating is lower than the rating just before it, or than its
                        rater&apos;s own previous rating of that skill.
                      </p>
                    ) : (
                      <>
                        <p className="t-body text-[color:var(--bone-300)]">
                          A newer rating is lower than an earlier one for the same skill. That can be a hard
                          day, a different standard or a real change; you judge it. Nothing here changes
                          either rating.
                        </p>
                        <ul className="space-y-[var(--s1)]">
                          {data.skill_ratings_went_back.map((pair) => (
                            <li key={`${pair.skill_family_id}-${pair.compared_with}`}>
                              <span data-testid="went-back-pair">
                                <span className="font-semibold">{pair.skill_family_name}</span>
                                {pair.compared_with === 'same_rater_before' ? ", against the same rater's earlier rating" : ''}:{' '}
                                {rated(pair.earlier)}, then {rated(pair.newer)}
                              </span>
                              {/* SKREG-2b, Jason's Q1 = A: the line stays where it is; a mark
                                  adds who, when and the note under it. Nothing moves, nothing
                                  is counted, and no rating changes. */}
                              {Array.isArray(pair.reviews) ? (
                                <div className="mt-[var(--s1)] space-y-[var(--s1)] text-[length:var(--t-sm)] text-[color:var(--bone-300)]">
                                  {pair.reviews.map((r, i) => (
                                    <div key={i}>
                                      <p>{i === 0 ? `Reviewed ${reviewedBy(r)}` : `Earlier: reviewed ${reviewedBy(r)}`}</p>
                                      {r.note && <p className="pl-[var(--s3)]">{r.note}</p>}
                                    </div>
                                  ))}
                                  {reviewing === pairKey(pair) ? (
                                    <form onSubmit={(event) => void submitReview(event, pair)} className="space-y-[var(--s2)]">
                                      <div className="field">
                                        <label htmlFor={`review-${pairKey(pair)}`} className="t-label">
                                          What do you make of it? For example a hard day, a different standard or a real change. (optional)
                                        </label>
                                        <input
                                          id={`review-${pairKey(pair)}`}
                                          value={reviewNote}
                                          maxLength={500}
                                          onChange={(event) => setReviewNote(event.target.value)}
                                          className="input"
                                        />
                                      </div>
                                      <div className="flex gap-[var(--s2)]">
                                        <button type="submit" className="btn min-h-[var(--tap)]" disabled={saving}>Save</button>
                                        <button
                                          type="button"
                                          className="btn btn--ghost min-h-[var(--tap)]"
                                          onClick={() => { setReviewing(null); setReviewNote(''); }}
                                        >
                                          Cancel
                                        </button>
                                      </div>
                                    </form>
                                  ) : (
                                    <button
                                      type="button"
                                      className="btn btn--ghost min-h-[var(--tap)]"
                                      disabled={saving}
                                      onClick={() => { setReviewing(pairKey(pair)); setReviewNote(''); }}
                                    >
                                      {pair.reviews.length > 0 ? 'Add another review' : 'Mark reviewed'}
                                    </button>
                                  )}
                                </div>
                              ) : (
                                <p className="mt-[var(--s1)] text-[length:var(--t-sm)] text-[color:var(--bone-300)]">
                                  Could not load whether this was reviewed.
                                </p>
                              )}
                            </li>
                          ))}
                        </ul>
                      </>
                    )
                  ) : (
                    <p className="t-body text-[color:var(--bone-300)]">
                      Could not check whether a rating is lower than an earlier one.
                    </p>
                  )}
                </div>
              )}
              <ol className={wear('space-y-[var(--s1)] text-[length:var(--t-sm)] text-[color:var(--bone-300)]', s.scale)}>
                {data.rating_levels.map((l) => (
                  <li key={l.level}><span className="font-semibold">{l.level} {l.label}:</span> {l.description}</li>
                ))}
              </ol>
              <form onSubmit={submitRatings} className="space-y-[var(--s4)]">
                {table ? (
                  <div className={s.rows}>
                    {data.skill_families.map((family) => {
                      const id = `rate-${family.skill_family_id}`;
                      const box = (level: string, words: ReactNode) => (
                        <label key={level} className={level ? s.score : s.unrated}>
                          <input
                            type="radio"
                            name={id}
                            value={level}
                            checked={String(ratings[family.skill_family_id] ?? '') === level}
                            onChange={() => rate(family.skill_family_id, level)}
                          />
                          <span>{words}</span>
                        </label>
                      );
                      return (
                        <div key={family.skill_family_id} role="radiogroup" aria-labelledby={id} className={s.family}>
                          <p id={id} className={s.name}>{family.name}</p>
                          {box('', 'Not rated')}
                          {data.rating_levels.map((l) => box(String(l.level), <><b>{l.level}</b> {l.label}</>))}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="grid gap-[var(--s3)] sm:grid-cols-2">
                    {data.skill_families.map((family) => (
                      <div key={family.skill_family_id} className="field">
                        <label htmlFor={`rate-${family.skill_family_id}`} className="t-label">{family.name}</label>
                        <select
                          id={`rate-${family.skill_family_id}`}
                          value={ratings[family.skill_family_id] ?? ''}
                          onChange={(event) => rate(family.skill_family_id, event.target.value)}
                          className="select"
                        >
                          <option value="">Not rated</option>
                          {data.rating_levels.map((l) => (
                            <option key={l.level} value={l.level}>{l.level} {l.label}</option>
                          ))}
                        </select>
                      </div>
                    ))}
                  </div>
                )}
                <div className="grid gap-[var(--s4)] sm:grid-cols-2">
                  <div className="field">
                    <label htmlFor="ratingDate" className="t-label">Rating date (blank = today)</label>
                    <input
                      id="ratingDate"
                      type="date"
                      value={ratingDate}
                      onChange={(event) => setRatingDate(event.target.value)}
                      className="input"
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="ratingNote" className="t-label">Note (optional)</label>
                    <input
                      id="ratingNote"
                      value={ratingNote}
                      maxLength={500}
                      onChange={(event) => setRatingNote(event.target.value)}
                      className="input"
                    />
                  </div>
                </div>
                <button type="submit" className="btn" disabled={saving}>Save ratings</button>
              </form>
            </section>

            {dataState !== 'unavailable' && <section className={wear('mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]', `mat-leather ${s.past}`)}>
              <h2 className="t-eyebrow">History{athleteName ? ` for ${athleteName}` : ''}</h2>
              {data.history_truncated && (
                <p className="t-body text-[color:var(--bone-300)]">
                  Showing the newest {data.history.filter((h) => h.kind !== 'timed').length} entries. Older entries exist and are not shown here.
                </p>
              )}
              {data.history.every((h) => h.kind === 'timed') ? (
                <p className="t-body text-[color:var(--bone-300)]">Nothing recorded yet.</p>
              ) : (
                <>
                  {data.jump_protocols.map((p) => {
                    const rows = data.history.filter((h) => h.protocol_id === p.protocol_id);
                    if (rows.length === 0) return null;
                    return (
                      <div key={p.protocol_id}>
                        <h3 className="t-label">{p.name}</h3>
                        <ul className="mt-[var(--s1)] space-y-[var(--s1)]">
                          {rows.map((h) => (
                            <li key={h.assessment_id}>
                              {day(h.administered_on)}: <span className="font-semibold">{h.value} cm</span>
                              {h.note ? <span className="text-[color:var(--bone-300)]"> — {h.note}</span> : null}
                            </li>
                          ))}
                        </ul>
                      </div>
                    );
                  })}
                  {data.history.some((h) => h.kind === 'shuttle') && (
                    <div>
                      <h3 className="t-label">20-m shuttle run</h3>
                      <ul className="mt-[var(--s1)] space-y-[var(--s1)]">
                        {data.history.filter((h) => h.kind === 'shuttle').map((h) => (
                          <li key={h.assessment_id}>
                            {day(h.administered_on)}: <span className="font-semibold">Level {h.value}, shuttle {h.shuttle}</span>
                            {h.note ? <span className="text-[color:var(--bone-300)]"> — {h.note}</span> : null}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {data.skill_families.map((family) => {
                    const rows = data.history.filter((h) => h.skill_family_id === family.skill_family_id);
                    if (rows.length === 0) return null;
                    return (
                      <div key={family.skill_family_id}>
                        <h3 className="t-label">{family.name}</h3>
                        <ul className="mt-[var(--s1)] space-y-[var(--s1)]">
                          {rows.map((h) => (
                            <li key={h.assessment_id}>
                              {day(h.administered_on)}: <span className="font-semibold">{h.value} {levelLabel(h.value)}</span>
                              {h.note ? <span className="text-[color:var(--bone-300)]"> — {h.note}</span> : null}
                            </li>
                          ))}
                        </ul>
                      </div>
                    );
                  })}
                </>
              )}
            </section>}
          </>
        )}
        </>)}

        {athleteId && beside(s.timed, <AthleticismTestsPanel key={`timed-${athleteId}`} athleteId={athleteId} athleteName={athleteName} onSaved={bumpRetest} atTheTable={table} />)}
        {athleteId && sheets && data && beside(s.other, (
          <ImportedTestsPanel
            key={`imported-${athleteId}`}
            athleteId={athleteId}
            athleteName={athleteName}
            tests={data.imported_tests ?? []}
            results={data.imported_results ?? []}
            truncated={!!data.imported_results_truncated}
            unavailable={!!data.imported_unavailable}
            onSaved={async () => {
              bumpRetest();
              const [reread] = await Promise.all([loadAthlete(athleteId, true), loadQueue(athleteId, true)]);
              return table ? reread : undefined;
            }}
            atTheTable={table}
          />
        ))}
        {athleteId && beside(s.mobility, <MobilityTestsPanel key={`mobility-${athleteId}`} athleteId={athleteId} athleteName={athleteName} onSaved={bumpRetest} atTheTable={table} />)}
        {athleteId && <RetestTrainingPanel key={`retest-${athleteId}`} athleteId={athleteId} athleteName={athleteName} revision={retestRevision} />}
      </div>
    </RoleStandaloneView>
  );
}
