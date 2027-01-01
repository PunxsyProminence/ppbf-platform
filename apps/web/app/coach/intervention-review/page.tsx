'use client';

import { type FocusEvent, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import RoleSessionGate from '@/components/RoleSessionGate';
import { apiBase } from '@/lib/apiBase';
import { formatGymDate, formatGymDateShort, formatGymDay, formatGymStamp } from '@/src/lib/gymTime';
import BackHome from '@/components/BackHome';
import ClusterNav from '@/components/ClusterNav';
import { AthleteNameLink } from '@/components/AthleteRecordLinks';
import { useRoomLook } from '@/components/look/roomLook';

import s from './LacedUp.module.css';

// Intervention review (module 026 slice 3): the whole loop on one page --
// DECISION -> PLANNED -> ACTUAL -> WHAT HAPPENED -> WHAT WE LEARNED.
// Every verdict here is a recorded human judgment with three SEPARATE
// answers (performance, hypothesis, learning); the page offers no way to
// collapse them into a score. A miss reviewed honestly is a finding, not
// a failure to hide.

interface ExecutionSummary {
  execution_id: string;
  athlete_name: string | null;
  athlete_id: string;
  protocol_title: string | null;
  protocol_id: string;
  protocol_version: number;
  status: string;
  planned_exposure: Record<string, number>;
  actual_exposure: Record<string, number>;
  adherence: string;
  deviations: string;
  stop_change_reason: string;
  created_at: string;
}

interface EvidenceLink {
  link_id: string;
  evidence_role: string;
  source_kind: string;
  source_id: string;
  note: string;
  status: string;
  removed_reason: string;
  // Computed by the API at read time: false when a film-study source's
  // proposal is not (or no longer) accepted. The row still renders -- links
  // are stamped, never hidden -- it just may not pass for evidence.
  source_admissible: boolean;
  inadmissible_reason?: string | null;
  // What the linked record is; null when it is no longer there.
  source_record?: { recorded_on: string | null; description: string } | null;
}

/* One record of this athlete's that may be linked (25B-F5). */
interface EligibleRecord {
  source_kind: string;
  source_id: string;
  recorded_on: string | null;
  description: string;
  source_admissible: boolean;
  inadmissible_reason: string | null;
}

/* The list belongs to the execution it was asked for, so one athlete's records
   are never offered on another's. */
interface EligibleList {
  executionId: string;
  status: 'loading' | 'failed' | 'ready';
  records: EligibleRecord[];
  more: string[];
}

interface OutcomeReview {
  review_id: string;
  performance_result: string;
  performance_notes: string;
  hypothesis_result: string;
  learning_signal: string;
  learning_notes: string;
}

/* An earlier verdict, kept as history (issue #1481): replaced by a later
   review, or retired when the record was reopened. */
interface RetiredReview extends OutcomeReview {
  retired_on_reopen: boolean;
  retired_at: string;
  reviewed_at: string;
}

interface ChainItem {
  execution: ExecutionSummary;
  decision_text: string | null;
  evidence: EvidenceLink[];
  review: OutcomeReview | null;
  review_history?: RetiredReview[];
}

/* The history line's opening words. Wording PROPOSED for Jason. */
function retiredLabel(entry: RetiredReview): string {
  const when = formatGymDate(entry.retired_at) ?? entry.retired_at;
  return entry.retired_on_reopen
    ? `Retired when the record was reopened, ${when}`
    : `Replaced by a later review, ${when}`;
}

const EVIDENCE_ROLES = [
  'baseline', 'during_intervention', 'immediate_post', 'retention',
  'transfer', 'counterevidence', 'adverse_response', 'context',
];

const SOURCE_KINDS = ['training_attempt', 'readiness', 'assessment', 'film_study', 'activity_log'];

const PERFORMANCE_RESULTS = ['improved', 'unchanged', 'declined', 'mixed', 'unknown'];

const HYPOTHESIS_RESULTS = [
  'supported', 'partially_supported', 'contradicted', 'unresolved', 'confounded', 'insufficient_evidence',
];

const LEARNING_SIGNALS = [
  'prior_belief_strengthened', 'prior_belief_weakened', 'boundary_condition_discovered',
  'intervention_non_response', 'transfer_failure', 'retention_failure',
  'implementation_failure', 'attribution_changed', 'redundant_evidence', 'unresolved',
];

const words = (value: string) => value.replaceAll('_', ' ');

// Shown when a write went through and only the reload after it failed: the
// work is saved, and saying "Failed" would invite doing it twice.
const NOT_REFRESHED = 'The list could not be refreshed. Reload the page to see the latest.';

function exposureText(exposure: Record<string, number>): string {
  const entries = Object.entries(exposure);
  if (entries.length === 0) return 'none recorded';
  return entries.map(([dimension, amount]) => `${words(dimension)}: ${amount}`).join(' · ');
}

// WRONGREC-1 (6B-F2): every execution is one athlete's, so each review or
// link form opens empty and Cancel empties it. A review typed for one
// athlete's execution is never recorded on another's.
const EMPTY_REVIEW_FORM = {
  performance_result: 'unknown', performance_notes: '',
  hypothesis_result: 'unresolved', learning_signal: 'unresolved', learning_notes: '',
};
const EMPTY_LINK_FORM = { evidence_role: 'baseline', source_kind: 'training_attempt', source_id: '', note: '' };

// Each inadmissible row says its own reason (25B-F7).
const INADMISSIBLE_WORDS: Record<string, string> = {
  film_study_not_accepted: 'no accepted proposal',
  film_study_missing: 'the proposal record is gone',
  readiness_not_validated: 'readiness method not validated',
  readiness_value_out_of_range: 'readiness value outside the valid range',
  readiness_missing: 'the readiness record is gone',
};

const inadmissibleWords = (reason?: string | null) => INADMISSIBLE_WORDS[reason ?? ''] ?? 'not usable as evidence';

/* A record in words: what it is, then when. An instant keeps its time, so two
   attempts on one day read apart. */
function recordText(record: { recorded_on: string | null; description: string }): string {
  const on = record.recorded_on;
  const when = on && (on.length === 10 ? formatGymDay(on) : formatGymStamp(on));
  return when ? `${record.description}, ${when}` : record.description;
}

/** A text box is brought into sight by its first line, so a phone's foot bar could stand over the rest of it. */
function clearOfTheFoot({ currentTarget: box }: FocusEvent<HTMLTextAreaElement>) {
  window.requestAnimationFrame(() => {
    if (document.activeElement !== box) return; // the keyboard has moved on
    const under = box.getBoundingClientRect().bottom + Math.min(96, window.innerHeight * 0.2) - window.innerHeight;
    if (under > 0) window.scrollBy(0, under);
  });
}

export default function InterventionReviewPage() {
  // THE LACED CUFF (LacedUp.module.css) or the page from before it: one drawing, dressed twice.
  const cuff = useRoomLook('cornerWork') === 'new';
  const [items, setItems] = useState<ChainItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // Which form the new look says it on, by what the form is for and whose it is; null is over the page, and there it says
  // whose it was.
  const [failedAt, setFailedAt] = useState<string | null>(null);
  const [failedAbout, setFailedAbout] = useState('');
  const [failuresSaid, setFailuresSaid] = useState(0);
  const failureRef = useRef<HTMLDivElement>(null);
  const fail = useCallback((words: string, at: string | null = null, about = '') => {
    setErrorMessage(words);
    setFailedAt(at);
    setFailedAbout(about);
    setFailuresSaid((said) => said + 1);
  }, []);
  // Brings it into sight, clear of the bars. In an effect, so the notice is on the page before it is looked for.
  useEffect(() => {
    if (cuff && failuresSaid > 0) failureRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [cuff, failuresSaid]);
  // What is on its way: the form it was sent from, as for `failedAt`.
  const [sending, setSending] = useState<string | null>(null);
  const busy = sending !== null;
  const [linkingFor, setLinkingFor] = useState<string | null>(null);
  const [linkForm, setLinkForm] = useState(EMPTY_LINK_FORM);
  const [eligible, setEligible] = useState<EligibleList | null>(null);
  const eligibleAsk = useRef(0);
  const [reviewingFor, setReviewingFor] = useState<string | null>(null);
  // The verdict this screen was showing when the review form opened (null:
  // none). It goes back with the review, so a verdict someone else recorded
  // since is not replaced unseen.
  const [reviewingOver, setReviewingOver] = useState<string | null>(null);
  const [reviewForm, setReviewForm] = useState(EMPTY_REVIEW_FORM);
  const [removingLink, setRemovingLink] = useState<string | null>(null);
  const [removeReason, setRemoveReason] = useState('');

  const reload = useCallback(async (signal?: AbortSignal) => {
    const response = await fetch(`${apiBase()}/api/pilot/coach/intervention-review`, {
      credentials: 'include',
      signal,
    });
    if (!response.ok) throw new Error('Unable to load the review chain.');
    const payload = (await response.json()) as { items?: ChainItem[] };
    setItems(payload.items ?? []);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        await reload(controller.signal);
        if (controller.signal.aborted) return;
        setLoaded(true);
      } catch {
        if (controller.signal.aborted) return;
        fail('Unable to load the review chain.');
        setLoaded(true);
      }
    })();
    return () => controller.abort();
  }, [fail, reload]);

  const loadEligible = async (executionId: string) => {
    const ask = ++eligibleAsk.current;
    setLinkForm((f) => ({ ...f, source_id: '' }));
    setEligible({ executionId, status: 'loading', records: [], more: [] });
    let answer: EligibleList;
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/coach/intervention-review?eligible_for=${encodeURIComponent(executionId)}`,
        { credentials: 'include' },
      );
      if (!response.ok) throw new Error('Unable to load the records.');
      const payload = (await response.json()) as { records?: EligibleRecord[]; more?: string[] };
      answer = { executionId, status: 'ready', records: payload.records ?? [], more: payload.more ?? [] };
    } catch {
      answer = { executionId, status: 'failed', records: [], more: [] };
    }
    // Only the newest ask may answer: a slow one for a form since left, or
    // since reopened, is dropped.
    if (ask === eligibleAsk.current) setEligible(answer);
  };

  /** A form opens with nothing on it that was said about the one before: that is said over the page. */
  const openFresh = (form: string) => setFailedAt((at) => (at === form ? null : at));

  /** Whose work a form is about. */
  const whose = (id: string) => {
    const mine = items.find((entry) => entry.execution.execution_id === id || entry.evidence.some((link) => link.link_id === id))?.execution;
    return mine ? `${mine.protocol_title ?? mine.protocol_id} (v${mine.protocol_version}) · ${mine.athlete_name ?? mine.athlete_id}` : '';
  };

  /** Resolves null when the write failed; otherwise what the server answered,
   * and whether the list was read again after it. */
  const send = async (
    method: 'POST' | 'PATCH',
    body: Record<string, unknown>,
    failure: string,
    form: 'link' | 'review' | 'remove',
    id: string,
  ): Promise<{ item?: unknown; refreshed: boolean } | null> => {
    setSending(`${form} ${id}`);
    let answered: { item?: unknown } = {};
    let refreshed = false;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/intervention-review`, {
        method,
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        const err = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `${failure} (${response.status})`);
      }
      answered = (await response.json().catch(() => ({}))) as { item?: unknown };
    } catch (error) {
      fail(error instanceof Error ? error.message : failure, `${form} ${id}`, whose(id));
      setSending(null);
      return null;
    }
    // The write is done from here on. A reload that fails is reported as
    // that, and the caller still closes its form: leaving it open would
    // invite sending the same write again.
    try {
      await reload();
      refreshed = true;
      setErrorMessage(null);
    } catch {
      fail(NOT_REFRESHED);
    } finally {
      setSending(null);
    }
    return { ...answered, refreshed };
  };

  const post = (body: Record<string, unknown>, failure: string, form: 'link' | 'review', id: string) => send('POST', body, failure, form, id);

  // Unlinking strikes the association only. The link stays on the record,
  // stamped with the reason; the attempt, assessment or film note it pointed
  // at is not touched by this or by anything the server does with it.
  const handleRemove = async (linkId: string) => {
    const reason = removeReason.trim();
    if (!reason) {
      fail('Say why this link no longer counts before removing it.', `remove ${linkId}`, whose(linkId));
      return;
    }
    const ok = await send('PATCH', {
      action: 'remove_evidence',
      link_id: linkId,
      removed_reason: reason,
    }, 'Unable to remove the link.', 'remove', linkId);
    if (ok) {
      // Stamped here as the server stamped it, so the link reads removed even
      // when the reload did not come back. After a good reload it already
      // does, and this changes nothing.
      setItems((current) => current.map((entry) => ({
        ...entry,
        evidence: entry.evidence.map((link) => (link.link_id === linkId && link.status === 'active'
          ? { ...link, status: 'removed', removed_reason: reason }
          : link)),
      })));
      setRemovingLink(null);
      setRemoveReason('');
    }
  };

  const handleLink = async (executionId: string) => {
    if (!linkForm.source_id.trim()) {
      fail('Choose the record to link.', `link ${executionId}`, whose(executionId));
      return;
    }
    const ok = await post({
      action: 'link_evidence',
      execution_id: executionId,
      ...linkForm,
    }, 'Unable to link evidence.', 'link', executionId);
    if (ok) {
      setLinkingFor(null);
      setLinkForm(EMPTY_LINK_FORM);
    }
  };

  const handleReview = async (executionId: string) => {
    const ok = await post({
      action: 'review_outcome',
      execution_id: executionId,
      expected_review_id: reviewingOver,
      ...reviewForm,
    }, 'Unable to record the review.', 'review', executionId);
    if (ok) {
      // When the reload did not come back, the verdict is shown as the server
      // recorded it, so it stands on screen and the next review from this
      // screen names it. When the reload did come back the list is the truth
      // and is left alone: it may already hold a verdict someone else recorded
      // after this one, and this answer is the older of the two.
      const recorded = ok.item as OutcomeReview | undefined;
      if (!ok.refreshed && recorded?.review_id) {
        setItems((current) => current.map((entry) => (entry.execution.execution_id === executionId
          ? { ...entry, review: recorded }
          : entry)));
      }
      setReviewingFor(null);
      setReviewForm(EMPTY_REVIEW_FORM);
    }
  };

  const select = (
    id: string,
    label: string,
    value: string,
    options: string[],
    onChange: (value: string) => void,
  ) => (
    <div className="field">
      <label className="t-label" htmlFor={id}>{label}</label>
      <select id={id} className="select" value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((option) => (
          <option key={option} value={option}>{words(option)}</option>
        ))}
      </select>
    </div>
  );

  const recordPicker = (executionId: string, evidence: EvidenceLink[]) => {
    const id = `link-source-${executionId}`;
    const list = eligible?.executionId === executionId ? eligible : null;
    const records = (list?.records ?? []).filter((record) => record.source_kind === linkForm.source_kind);
    const kind = words(linkForm.source_kind);
    const failed = list?.status === 'failed';
    const loading = !failed && list?.status !== 'ready';
    // The same record in the same role is refused by the server.
    const linked = (record: EligibleRecord) => evidence.some((link) => link.status === 'active'
      && link.evidence_role === linkForm.evidence_role
      && link.source_kind === record.source_kind && link.source_id === record.source_id);
    const cut = list?.more.includes(linkForm.source_kind);
    // The wrapper stays mounted and takes focus on a retry, whose own button goes away.
    return (
      <div className="field" id={`${id}-field`} tabIndex={-1} aria-busy={loading}>
        {failed ? (
          <>
            <p className="t-body" role="alert">This athlete&apos;s records could not be loaded.</p>
            <button type="button" className="btn btn--ghost" onClick={() => {
              document.getElementById(`${id}-field`)?.focus();
              void loadEligible(executionId);
            }}>Try again</button>
          </>
        ) : (
          <>
            <label className="t-label" htmlFor={id}>Record</label>
            <select id={id} className="select" value={linkForm.source_id} disabled={loading || records.length === 0}
              aria-describedby={cut ? `${id}-cut` : undefined}
              onChange={(e) => setLinkForm((f) => ({ ...f, source_id: e.target.value }))}>
              <option value="">
                {loading ? 'Loading records…' : records.length === 0 ? `No ${kind} records that can be linked` : 'Choose a record'}
              </option>
              {records.map((record) => (
                <option key={record.source_id} value={record.source_id} disabled={linked(record)}>
                  {recordText(record)}
                  {record.source_admissible ? '' : ` (inadmissible: ${inadmissibleWords(record.inadmissible_reason)})`}
                  {linked(record) ? ' (already linked in this role)' : ''}
                </option>
              ))}
            </select>
            {cut && (
              <p id={`${id}-cut`} className="t-body">Showing the newest {records.length}. Older {kind} records are not listed.</p>
            )}
          </>
        )}
      </div>
    );
  };

  // On its form while that form is open; once it is shut it is said over the page, as in the old look.
  const forms = items.flatMap(({ execution, evidence }) => [
    linkingFor === execution.execution_id && `link ${execution.execution_id}`,
    reviewingFor === execution.execution_id && `review ${execution.execution_id}`,
    ...evidence.map((link) => link.status === 'active' && link.link_id === removingLink && `remove ${link.link_id}`),
  ]);
  const saidAt = cuff && failedAt && forms.includes(failedAt) ? failedAt : null;
  const failure = errorMessage && (
    <div ref={failureRef} className="alert alert--warning" role="alert">
      <span className="alert-icon" aria-hidden="true">▲</span>
      <div className="alert-body">
        <p className="alert-title">{errorMessage === NOT_REFRESHED ? 'Saved' : 'Failed'}</p>
        {cuff && saidAt === null && failedAbout && <p className="alert-msg">{failedAbout}</p>}
        {/* Written anew each time it is said, so that a screen reader says the same refusal twice. */}
        <p key={failuresSaid} className="alert-msg">{errorMessage}</p>
      </div>
    </div>
  );
  /** A row of the chain: laced where something was recorded, its eyelets empty where nothing was. */
  const row = (recorded: boolean, more = '') => (cuff ? `${recorded ? s.laced : s.bare}${more && ` ${more}`}` : undefined);

  return (
    <RoleSessionGate allowedRoles={['coach', 'admin']}>
      <main className="room room--floor min-h-screen bg-[var(--hide-950)] p-[var(--s5)] text-[color:var(--bone-200)]">
        <div className={cuff ? s.room : 'mx-auto w-full max-w-4xl'}>
          <header className={cuff ? s.top : 'mb-[var(--s5)]'}>
            <p className="t-eyebrow">Coach Workspace</p>
            <h1 className="t-command mt-[var(--s3)]" style={{ fontSize: 'var(--t-xl)' }}>What We Learned</h1>
            <ClusterNav cluster="interventions" />
            <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
              The whole loop, one athlete at a time: what was decided, what we planned, what we
              actually did, what the evidence says happened, and what it taught us. Three separate
              answers, never one score — and a miss reviewed honestly is a finding.
            </p>
          </header>

          {saidAt === null && failure}

          {loaded && (
            items.length === 0 && !errorMessage ? (
              <div data-paper={cuff ? '' : undefined} className={cuff ? s.none : 'mat-leather rounded-[var(--r-lg)]'}>
                <div className="empty">
                  <div className="empty-title">Nothing to review yet</div>
                  <p className="empty-msg mx-auto">Executions land here once the work is recorded.</p>
                </div>
              </div>
            ) : (
              <ul className={cuff ? s.cuffs : 'space-y-[var(--s3)]'}>
                {items.map(({ execution, decision_text, evidence, review, review_history: reviewHistory }) => (
                  <li key={execution.execution_id} data-paper={cuff ? '' : undefined} className={cuff ? s.cuff : 'mat-leather rounded-[var(--r-md)] p-[var(--s4)]'}>
                    <div className={cuff ? s.facts : 'flex flex-wrap items-center gap-[var(--s3)]'}>
                      <span className="t-body font-semibold text-[color:var(--bone-100)]">
                        {execution.protocol_title ?? execution.protocol_id} (v{execution.protocol_version})
                      </span>
                      <span className="t-data" style={{ fontSize: 'var(--t-xs)' }}>
                        {/* The name opens this athlete's Passbook (AS-11 Q4 = A).
                            A record with no name keeps its plain id, as before. */}
                        {execution.athlete_name
                          ? <AthleteNameLink athleteId={execution.athlete_id} name={execution.athlete_name} />
                          : execution.athlete_id}
                        {' '}· {execution.status.replaceAll('_', ' ')} · {formatGymDateShort(execution.created_at) ?? execution.created_at}
                      </span>
                    </div>

                    <dl className={cuff ? s.chain : 'mt-[var(--s3)] space-y-[var(--s2)]'}>
                      <div className={row(decision_text !== null)}>
                        <dt className="t-label" style={{ fontSize: 'var(--t-xs)' }}>Decision</dt>
                        <dd className="t-body" style={{ fontSize: 'var(--t-sm)' }}>
                          {decision_text ?? 'No linked decision — execution recorded directly against the protocol.'}
                        </dd>
                      </div>
                      <div className={row(Object.keys(execution.planned_exposure).length > 0, s.planned)}>
                        <dt className="t-label" style={{ fontSize: 'var(--t-xs)' }}>Planned</dt>
                        <dd className="t-body" style={{ fontSize: 'var(--t-sm)' }}>{exposureText(execution.planned_exposure)}</dd>
                      </div>
                      <div className={row(Object.keys(execution.actual_exposure).length > 0, s.done)}>
                        <dt className="t-label" style={{ fontSize: 'var(--t-xs)' }}>Actually did</dt>
                        <dd className="t-body" style={{ fontSize: 'var(--t-sm)' }}>
                          {exposureText(execution.actual_exposure)} — adherence {words(execution.adherence)}
                          {execution.deviations ? ` — ${execution.deviations}` : ''}
                          {execution.stop_change_reason ? ` — stopped: ${execution.stop_change_reason}` : ''}
                        </dd>
                      </div>
                      <div className={row(evidence.some((link) => link.status === 'active' && link.source_admissible !== false && link.source_record), s.shown)}>
                        <dt className="t-label" style={{ fontSize: 'var(--t-xs)' }}>What happened (evidence)</dt>
                        <dd className="t-body" style={{ fontSize: 'var(--t-sm)' }}>
                          {evidence.length === 0 ? 'No evidence linked yet.' : (
                            <ul className={cuff ? s.links : 'space-y-[var(--s1)]'}>
                              {evidence.map((link) => (
                                <li key={link.link_id} className={cuff && link.status === 'removed' ? s.struck : undefined}>
                                  <span className={`badge ${link.status === 'removed' ? 'badge--restricted' : link.evidence_role === 'counterevidence' || link.evidence_role === 'adverse_response' ? 'badge--restricted' : 'badge--monitor'}`}>
                                    <i aria-hidden="true">▪</i>{words(link.evidence_role)}
                                  </span>{' '}
                                  {words(link.source_kind)}: {link.source_record ? recordText(link.source_record) : 'the record is not available'}
                                  {link.source_admissible === false && (
                                    <>
                                      {' '}
                                      <span className="badge badge--restricted">
                                        <i aria-hidden="true">▪</i>inadmissible — {inadmissibleWords(link.inadmissible_reason)}
                                      </span>
                                    </>
                                  )}
                                  {link.note ? ` — ${link.note}` : ''}
                                  {link.status === 'removed' ? ` (removed: ${link.removed_reason})` : ''}
                                  {link.status === 'active' && removingLink !== link.link_id && (
                                    <>
                                      {' '}
                                      <button type="button" className="btn btn--ghost" disabled={busy}
                                        onClick={() => { openFresh(`remove ${link.link_id}`); setRemovingLink(link.link_id); setRemoveReason(''); }}>
                                        Remove link
                                      </button>
                                    </>
                                  )}
                                  {link.status === 'active' && removingLink === link.link_id && (
                                    <div className={cuff ? s.taking : 'mt-[var(--s2)] flex flex-wrap items-end gap-[var(--s2)]'}>
                                      {saidAt === `remove ${link.link_id}` && failure}
                                      <div className="field">
                                        <label className="t-label" htmlFor={`remove-reason-${link.link_id}`}>Why does this no longer count? (required)</label>
                                        <input id={`remove-reason-${link.link_id}`} className="input" value={removeReason}
                                          onChange={(e) => setRemoveReason(e.target.value)} />
                                      </div>
                                      <button type="button" className="btn" disabled={busy}
                                        onClick={() => void handleRemove(link.link_id)}>
                                        {sending === `remove ${link.link_id}` ? 'Removing…' : 'Remove it'}
                                      </button>
                                      <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => setRemovingLink(null)}>Cancel</button>
                                    </div>
                                  )}
                                </li>
                              ))}
                            </ul>
                          )}
                        </dd>
                      </div>
                      <div className={cuff ? (review ? s.tied : s.loose) : undefined}>
                        <dt className="t-label" style={{ fontSize: 'var(--t-xs)' }}>Learned</dt>
                        <dd className="t-body" style={{ fontSize: 'var(--t-sm)' }}>
                          {review ? (
                            <>
                              <span className="font-semibold">{words(review.performance_result)}</span>
                              {' — '}{review.performance_notes}
                              <br />
                              Hypothesis: <span className="font-semibold">{words(review.hypothesis_result)}</span>
                              {' · '}Learning: <span className="font-semibold">{words(review.learning_signal)}</span>
                              {review.learning_notes ? ` — ${review.learning_notes}` : ''}
                            </>
                          ) : reviewHistory && reviewHistory.length > 0
                            ? 'No standing verdict since the record was reopened.'
                            : 'Not yet reviewed by a human.'}
                        </dd>
                      </div>
                      {reviewHistory && reviewHistory.length > 0 && (
                        <div className={row(false)}>
                          <dt className="t-label" style={{ fontSize: 'var(--t-xs)' }}>Earlier verdicts</dt>
                          <dd className="t-body" style={{ fontSize: 'var(--t-sm)' }}>
                            <ul className={cuff ? s.earlier : 'space-y-[var(--s1)]'}>
                              {reviewHistory.map((entry) => (
                                <li key={entry.review_id}>
                                  {retiredLabel(entry)}: {words(entry.performance_result)}
                                  {' — '}{entry.performance_notes}
                                  {' · '}Hypothesis: {words(entry.hypothesis_result)}
                                  {' · '}reviewed {formatGymDate(entry.reviewed_at) ?? entry.reviewed_at}.
                                </li>
                              ))}
                            </ul>
                          </dd>
                        </div>
                      )}
                    </dl>

                    <div className={cuff ? s.acts : 'mt-[var(--s3)] flex flex-wrap gap-[var(--s2)]'}>
                      {linkingFor !== execution.execution_id && (
                        <button type="button" className="btn btn--ghost" disabled={busy}
                          onClick={() => { openFresh(`link ${execution.execution_id}`); setLinkingFor(execution.execution_id); setLinkForm(EMPTY_LINK_FORM); setReviewingFor(null); void loadEligible(execution.execution_id); }}>
                          Link evidence
                        </button>
                      )}
                      {(execution.status === 'completed' || execution.status === 'stopped') && reviewingFor !== execution.execution_id && (
                        <button type="button" className="btn btn--ghost" disabled={busy}
                          onClick={() => {
                            openFresh(`review ${execution.execution_id}`);
                            setReviewingFor(execution.execution_id);
                            setReviewForm(EMPTY_REVIEW_FORM);
                            setReviewingOver(review?.review_id ?? null);
                            setLinkingFor(null);
                          }}>
                          {review ? 'Re-review (supersedes)' : 'Review outcome'}
                        </button>
                      )}
                    </div>

                    {linkingFor === execution.execution_id && (
                      <div className={cuff ? s.writing : 'mt-[var(--s3)] border-t border-[color:var(--hide-800)] pt-[var(--s3)]'}>
                        {saidAt === `link ${execution.execution_id}` && failure}
                        <div className={cuff ? s.answers : 'grid gap-[var(--s2)] md:grid-cols-2'}>
                          {select(`link-role-${execution.execution_id}`, 'Evidence role', linkForm.evidence_role, EVIDENCE_ROLES,
                            (value) => setLinkForm((f) => ({ ...f, evidence_role: value, source_id: '' })))}
                          {select(`link-kind-${execution.execution_id}`, 'Source kind', linkForm.source_kind, SOURCE_KINDS,
                            (value) => setLinkForm((f) => ({ ...f, source_kind: value, source_id: '' })))}
                          {recordPicker(execution.execution_id, evidence)}
                          <div className="field">
                            <label className="t-label" htmlFor={`link-note-${execution.execution_id}`}>Note</label>
                            <input id={`link-note-${execution.execution_id}`} className="input" value={linkForm.note}
                              onChange={(e) => setLinkForm((f) => ({ ...f, note: e.target.value }))} />
                          </div>
                        </div>
                        <div className={cuff ? s.acts : 'mt-[var(--s2)] flex gap-[var(--s2)]'}>
                          <button type="button" className="btn" disabled={busy}
                            onClick={() => void handleLink(execution.execution_id)}>
                            {sending === `link ${execution.execution_id}` ? 'Linking…' : 'Link it'}
                          </button>
                          <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => { setLinkingFor(null); setLinkForm(EMPTY_LINK_FORM); }}>Cancel</button>
                        </div>
                      </div>
                    )}

                    {reviewingFor === execution.execution_id && (
                      <div className={cuff ? s.writing : 'mt-[var(--s3)] border-t border-[color:var(--hide-800)] pt-[var(--s3)]'}>
                        {saidAt === `review ${execution.execution_id}` && failure}
                        <div className={cuff ? `${s.answers} ${s.three}` : 'grid gap-[var(--s2)] md:grid-cols-3'}>
                          {select(`review-perf-${execution.execution_id}`, 'What happened', reviewForm.performance_result, PERFORMANCE_RESULTS,
                            (value) => setReviewForm((f) => ({ ...f, performance_result: value })))}
                          {select(`review-hyp-${execution.execution_id}`, 'The belief we tested', reviewForm.hypothesis_result, HYPOTHESIS_RESULTS,
                            (value) => setReviewForm((f) => ({ ...f, hypothesis_result: value })))}
                          {select(`review-learn-${execution.execution_id}`, 'What it revealed', reviewForm.learning_signal, LEARNING_SIGNALS,
                            (value) => setReviewForm((f) => ({ ...f, learning_signal: value })))}
                          <div className="field md:col-span-3">
                            <label className="t-label" htmlFor={`review-notes-${execution.execution_id}`}>What happened, in your words (required)</label>
                            <textarea id={`review-notes-${execution.execution_id}`} className="input" rows={2} value={reviewForm.performance_notes} onFocus={cuff ? clearOfTheFoot : undefined}
                              onChange={(e) => setReviewForm((f) => ({ ...f, performance_notes: e.target.value }))} />
                          </div>
                          <div className="field md:col-span-3">
                            <label className="t-label" htmlFor={`review-learning-${execution.execution_id}`}>Learning notes</label>
                            <input id={`review-learning-${execution.execution_id}`} className="input" value={reviewForm.learning_notes}
                              onChange={(e) => setReviewForm((f) => ({ ...f, learning_notes: e.target.value }))} />
                          </div>
                        </div>
                        <div className={cuff ? s.acts : 'mt-[var(--s2)] flex gap-[var(--s2)]'}>
                          <button type="button" className="btn" disabled={busy}
                            onClick={() => void handleReview(execution.execution_id)}>
                            {sending === `review ${execution.execution_id}` ? 'Recording…' : 'Record review'}
                          </button>
                          <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => { setReviewingFor(null); setReviewForm(EMPTY_REVIEW_FORM); }}>Cancel</button>
                        </div>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )
          )}

          <div className={cuff ? s.back : 'mt-[var(--s5)]'}>
            <Link href="/coach/intervention-executions" className="btn btn--ghost">The Work</Link>{' '}
            <Link href="/coach/intervention-protocols" className="btn btn--ghost">Protocols</Link>{' '}
            <BackHome />
          </div>
        </div>
      </main>
    </RoleSessionGate>
  );
}
