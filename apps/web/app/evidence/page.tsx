'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { useRoomLook } from '@/components/look/roomLook';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import { usePilotSession } from '@/components/usePilotSession';
import { apiBase } from '@/lib/apiBase';

import s from './EvidenceCage.module.css';

type Shelf = 'gym' | 'platform';

// RINT-05b words, approved by Jason in the RINT-05b lane, 2026-10-03. The gym shelf is the
// signed-in account's own organization (libraryShelf.ts), which this page does
// not know by name, so the label does not name a gym.
const SHELF_LABELS: Record<Shelf, string> = {
  gym: "Gym shelf (this account's gym only)",
  platform: 'Platform shelf (every gym reads this)',
};

type ReviewState = 'pending_review' | 'approved' | 'rejected';

interface ReviewSource {
  source_id: string;
  title: string;
  publisher: string | null;
  source_type: string;
  status: string;
  approval_state: ReviewState;
  verification_state: string;
}

interface ReviewDocument {
  document_id: string;
  source_id: string;
  document_name: string;
  ingest_state: string;
  index_completed_at: string | null;
  approval_state: ReviewState;
  verification_state: string;
  extraction_error: string | null;
  chunk_count: number;
}

interface ReviewQueue {
  sources: ReviewSource[];
  documents: ReviewDocument[];
}

const EMPTY_QUEUE: ReviewQueue = { sources: [], documents: [] };

type ReadResult = { shelf: Shelf; queue: ReviewQueue } | { shelf: Shelf; error: string };

// How long the page waits for its own session read before reading the gym shelf.
const SESSION_WAIT_MS = 5_000;

/* Law 3: approval state is a queue outcome -- glyph + uppercase label on the
   ladder. Law 7 handles the rejected outcome separately, as an ink stamp. */
const APPROVAL_BADGES: Record<ReviewState, { className: string; glyph: string; label: string }> = {
  pending_review: { className: 'badge badge--monitor', glyph: '◉', label: 'Pending Review' },
  approved: { className: 'badge badge--cleared', glyph: '✓', label: 'Approved' },
  rejected: { className: 'badge badge--restricted', glyph: '▲', label: 'Rejected' },
};

export default function EvidenceReviewPage() {
  // The page's own drawing in the new look: the evidence cage. One page, two drawings: the reads, the actions and the
  // words are the same lines below, and only what they are drawn on is chosen here.
  const newLook = useRoomLook('evidence') === 'new';
  const hang = (old: string, cage: string, paper = false) =>
    newLook ? { className: cage, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
  /** The label stuck on a bag or an envelope: a sheet with lettering of its own. */
  const label = newLook ? { className: s.label, 'data-paper': true, 'data-own': true } : {};
  /** A bag stands open while it waits for somebody, and is folded shut once it was approved or rejected. It says no more. */
  const packed = (as: string, state: ReviewState) => `${as} ${state === 'pending_review' ? s.open : s.shut}`;
  // RINT-05b (OD-2026-10-02-013 1B and 5A; OD-2026-10-02-015 D2). The platform
  // owner reviews the platform shelf here, and may switch to the gym shelf it
  // already reviewed. It opens on the platform shelf, its own. Every other
  // reviewer sees no switch and its requests name no shelf, as before.
  const session = usePilotSession();
  const isPlatformOwner = session.role === 'platform_owner';
  const [chosenShelf, setChosenShelf] = useState<Shelf | null>(null);
  const shelf: Shelf = chosenShelf ?? (isPlatformOwner ? 'platform' : 'gym');
  // The page waits for the session so the platform owner's first read is its
  // own shelf, but not forever: a session answer that never comes falls back
  // to the gym-shelf read every reviewer had before this change. A late
  // platform-owner answer then moves the page to the platform shelf.
  const [sessionWaitOver, setSessionWaitOver] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSessionWaitOver(true), SESSION_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  const roleKnown = !session.loading || sessionWaitOver;

  // What the last read answered, and for which shelf. The list, the failure
  // and the empty sentences are shown only for the shelf on screen: anything
  // else is a read still owed, which is the loading state. Before the first
  // read resolved, this page asserted both of its empty sentences at once --
  // an admin opening it saw "No sources" and "No documents" while the request
  // was still in flight. /research already solved this; the aria-busy note is
  // the same one it renders.
  const [result, setResult] = useState<ReadResult | null>(null);
  const loading = result === null || result.shelf !== shelf;
  const queue: ReviewQueue = !loading && 'queue' in result ? result.queue : EMPTY_QUEUE;
  const loadError = !loading && 'error' in result ? result.error : '';
  const [actionError, setActionError] = useState('');
  // The record a decision was refused on: in the new look the page goes up to the message, away from its buttons. Set
  // with the refusal and not with the press, since another record can be pressed before the answer comes. Empty when the
  // decision was saved and only the list could not be read again: a name there would say that the decision failed.
  const [actionAbout, setActionAbout] = useState('');
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (newLook && actionError) errorRef.current?.scrollIntoView?.({ block: 'center' });
  }, [newLook, actionError, actionAbout]);
  // A failed first read and a failed review action are different facts. When
  // the read failed the page does not know what the library holds, so the
  // empty sentences below must not speak; a failed action says nothing about
  // the list that is already on screen.
  const error = loadError || actionError;
  const [busyKey, setBusyKey] = useState('');
  // Only the newest read may fill the list.
  const readSeq = useRef(0);

  const fetchQueue = useCallback(async (): Promise<ReviewQueue> => {
    const shelfParam = shelf === 'platform' ? '&shelf=platform' : '';
    const response = await fetch(`${apiBase()}/api/pilot/shadow/evidence/review?limit=200${shelfParam}`, {
      credentials: 'include',
      cache: 'no-store',
    });
    if (!response.ok) throw new Error('Unable to load the evidence review queue.');
    return response.json() as Promise<ReviewQueue>;
  }, [shelf]);

  useEffect(() => {
    if (!roleKnown) return;
    const seq = ++readSeq.current;
    const readShelf = shelf;
    void fetchQueue().then(
      (loaded) => {
        if (seq === readSeq.current) setResult({ shelf: readShelf, queue: loaded });
      },
      (failure: unknown) => {
        if (seq === readSeq.current) {
          setResult({ shelf: readShelf, error: failure instanceof Error ? failure.message : 'Unable to load evidence.' });
        }
      },
    );
  }, [fetchQueue, roleKnown, shelf]);

  const where = shelf === 'platform' ? 'on the platform shelf' : 'for this organization';

  const chooseShelf = (next: Shelf) => {
    if (next === shelf) return;
    setActionError('');
    setChosenShelf(next);
  };

  const update = async (payload: Record<string, string>, name: string) => {
    const key = `${payload.entityType}:${payload.entityId}:${payload.action}`;
    // Taken before the request: a shelf switch while it is in flight starts a
    // newer read, and this refresh must then not overwrite it.
    const seq = readSeq.current;
    const actingShelf = shelf;
    setBusyKey(key);
    setActionError('');
    let saved = false;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/shadow/evidence/review`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(actingShelf === 'platform' ? { ...payload, shelf: actingShelf } : payload),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(body.error ?? 'Evidence review failed.');
      }
      saved = true;
      const refreshed = await fetchQueue();
      if (seq === readSeq.current) setResult({ shelf: actingShelf, queue: refreshed });
    } catch (updateError) {
      setActionError(updateError instanceof Error ? updateError.message : 'Evidence review failed.');
      setActionAbout(saved ? '' : name);
    } finally {
      setBusyKey('');
    }
  };

  const reviewButtons = (entityType: 'source' | 'document', entityId: string, name: string) => (
    <div {...hang('flex flex-wrap gap-[var(--s3)]', s.decide)}>
      {(['approved', 'rejected'] as const).map((approvalState) => {
        const key = `${entityType}:${entityId}:review`;
        return (
          <button
            key={approvalState}
            type="button"
            disabled={busyKey === key}
            onClick={() => void update({
              entityType,
              entityId,
              action: 'review',
              approvalState,
            }, name)}
            /* Law 2: the reject control is a control, not a status -- it stays
               off the status rungs and wears the ghost chassis. The outcome it
               produces is what gets the stamp. (Red itself is not reserved,
               OD-2026-09-29-001.) */
            className={`${approvalState === 'approved' ? 'btn' : 'btn btn--ghost'} disabled:cursor-not-allowed disabled:opacity-60`}
          >
            {approvalState === 'approved' ? 'Approve + verify' : 'Reject'}
          </button>
        );
      })}
    </div>
  );

  // Nobody has seen in while the read is owed or failed: the cage is then drawn shut, never as an empty shelf.
  const cage = `${s.cage} ${loading || loadError ? s.closed : ''}`;
  const plate = newLook ? { className: s.plate } : { className: 't-command', style: { fontSize: 'var(--t-md)' } };

  return (
    <RoleStandaloneView
      roleLabel="Evidence Review Queue"
      routeLabel="/evidence"
      allowedRoles={['admin', 'platform_owner']}
      room="file"
    >
      <div {...hang('space-y-[var(--s5)]', s.room)}>
        <header {...hang('mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]', s.top)}>
          <p className="t-eyebrow">SHADOW Evidence</p>
          <h1 className="t-command mt-[var(--s2)]" style={newLook ? undefined : { fontSize: 'var(--t-xl)' }}>
            Evidence Review Queue
          </h1>
          <p {...hang('t-body mt-[var(--s3)] max-w-[64ch]', s.rule, true)}>
            Only approved, verified, fully indexed documents can support SHADOW citations.
          </p>
          {/* The read returns the whole library with anything pending sorted
              to the top -- it is not filtered to a queue. Saying so is what
              makes the empty states below mean what they say. */}
          <p {...hang('t-muted mt-[var(--s3)] max-w-[64ch]', s.held)}>
            Every source and document held {where} is listed, with anything awaiting review sorted first.
          </p>
          {isPlatformOwner ? (
            <div role="group" aria-label="Which shelf to review" className="mt-[var(--s4)] flex flex-wrap gap-[var(--s3)]">
              {(['platform', 'gym'] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={shelf === option}
                  onClick={() => chooseShelf(option)}
                  className={shelf === option ? 'btn' : 'btn btn--ghost'}
                >
                  {SHELF_LABELS[option]}
                </button>
              ))}
            </div>
          ) : null}
        </header>

        {error ? (
          <div ref={errorRef} role="alert" {...hang('mat-leather rounded-[var(--r-md)] border-2 border-[color:var(--restricted)] p-[var(--s4)]', s.failed, true)}>
            <span className="badge badge--restricted">
              <i>▲</i>Review Error
            </span>
            {newLook && !loadError && actionAbout ? <p className={s.about}>{actionAbout}</p> : null}
            <p className="t-body mt-[var(--s3)]">{error}</p>
          </div>
        ) : null}

        {loading ? (
          <section aria-busy="true" {...hang('mat-paper note-torn rounded-[var(--r-sm)] p-[var(--s5)]', s.slip, true)}>
            {/* .working pins --brass-300, which is tuned for leather and
                measures about 1.2:1 on paper. --brass-800 is the rung
                .mat-paper already restates .t-eyebrow to for exactly this
                reason (6.49:1); the glyph is a ::before on this element, so
                the ink has to be set here rather than on a child. */}
            <span className="working" style={{ color: 'var(--brass-800)' }}>Loading the evidence library...</span>
          </section>
        ) : null}

        <section {...hang('space-y-[var(--s4)]', cage)}>
          <h2 {...plate}>
            <span className="text-[color:var(--hide-900)]">Sources</span>
          </h2>
          {/* The ink goes on a child span, exactly as the heading above does.
              ppbf.css is unlayered and .t-body states a bone colour, so a
              Tailwind text-[…] utility on the same element loses the cascade
              and never lands -- this line was rendering bone-on-cork at
              2.34:1. A span carries no .t-body of its own, so it wins. */}
          {!loading && !loadError && queue.sources.length === 0 ? (
            <p {...hang('t-body', s.slip, true)}>
              <span className="text-[color:var(--hide-800)]">
                No sources have been recorded {where} yet. This is an empty library, not a cleared
                queue.
              </span>
            </p>
          ) : null}
          {queue.sources.map((source) => {
            const badge = APPROVAL_BADGES[source.approval_state];
            return (
              <article key={source.source_id} {...hang('mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]', packed(s.bag, source.approval_state))}>
                <div {...hang('flex flex-wrap items-start justify-between gap-[var(--s4)]', s.packed)}>
                  <div {...label}>
                    <div {...hang('flex flex-wrap items-center gap-[var(--s3)]', s.what)}>
                      <h3 {...hang('t-body font-bold text-[color:var(--bone-100)]', s.name)}>{source.title}</h3>
                      <span className={badge.className}>
                        <i>{badge.glyph}</i>
                        {badge.label}
                      </span>
                    </div>
                    <p {...hang('t-muted mt-[var(--s2)]', s.line)}>
                      {source.publisher || 'Publisher unavailable'} · {source.source_type} · {source.status}
                    </p>
                    {/* Law 4: the review record itself is auditable -- mono voice. */}
                    <p {...hang('t-data mt-[var(--s2)] text-[color:var(--bone-300)]', s.line)}>
                      {source.approval_state} / {source.verification_state}
                    </p>
                    {/* Law 7: a rejection is a governance refusal, so it is a
                        static ink stamp on the record -- never a dismissible
                        notice. */}
                    {source.approval_state === 'rejected' ? (
                      <span className="stamp mt-[var(--s4)]">Rejected</span>
                    ) : null}
                  </div>
                  {reviewButtons('source', source.source_id, source.title)}
                </div>
              </article>
            );
          })}
        </section>

        <section {...hang('space-y-[var(--s4)]', cage)}>
          <h2 {...plate}>
            <span className="text-[color:var(--hide-900)]">Documents</span>
          </h2>
          {!loading && !loadError && queue.documents.length === 0 ? (
            <p {...hang('t-body', s.slip, true)}>
              <span className="text-[color:var(--hide-800)]">
                No documents have been recorded {where} yet. This is an empty library, not a cleared
                queue.
              </span>
            </p>
          ) : null}
          {queue.documents.map((document) => {
            const badge = APPROVAL_BADGES[document.approval_state];
            return (
              <article key={document.document_id} {...hang('mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]', packed(s.envelope, document.approval_state))}>
                <div {...hang('flex flex-wrap items-start justify-between gap-[var(--s4)]', s.packed)}>
                  <div {...label}>
                    <div {...hang('flex flex-wrap items-center gap-[var(--s3)]', s.what)}>
                      <h3 {...hang('t-body font-bold text-[color:var(--bone-100)]', s.name)}>{document.document_name}</h3>
                      <span className={badge.className}>
                        <i>{badge.glyph}</i>
                        {badge.label}
                      </span>
                    </div>
                    {/* chunk_count counts every chunk row for the document
                        regardless of state (listShadowLibraryReviewQueue does
                        a plain count over shadow_library_chunks), so calling
                        them 'indexed' contradicted the ingest_state printed
                        two words earlier -- 'chunking · 14 indexed chunks'
                        named as indexed exactly the chunks the retrieval gate
                        would refuse. Indexing is confirmed by
                        index_completed_at and by nothing else, so that is the
                        field that gets to say so. */}
                    <p {...hang('t-muted mt-[var(--s2)]', s.line)}>
                      {document.ingest_state} · {document.chunk_count} chunk
                      {document.chunk_count === 1 ? '' : 's'} stored ·{' '}
                      {document.index_completed_at ? 'indexing confirmed' : 'indexing not confirmed'}
                    </p>
                    <p {...hang('t-data mt-[var(--s2)] text-[color:var(--bone-300)]', s.line)}>
                      {document.approval_state} / {document.verification_state}
                    </p>
                    {document.approval_state === 'rejected' ? (
                      <span className="stamp mt-[var(--s4)]">Rejected</span>
                    ) : null}
                    {/* Law 7: a document that cannot be approved carries the
                        refusal as ink on the record, with the reason beside it. */}
                    {document.extraction_error ? (
                      <div className="mt-[var(--s4)]">
                        <span className="stamp stamp--flat">Cannot Approve</span>
                        <p {...hang('t-muted mt-[var(--s2)]', s.line)}>Extraction failed; this document cannot be approved.</p>
                      </div>
                    ) : null}
                  </div>
                  <div {...hang('space-y-[var(--s3)]', s.steps)}>
                    {document.chunk_count > 0 && !document.index_completed_at ? (
                      <button
                        type="button"
                        disabled={busyKey === `document:${document.document_id}:complete_indexing`}
                        onClick={() => void update({
                          entityType: 'document',
                          entityId: document.document_id,
                          action: 'complete_indexing',
                        }, document.document_name)}
                        className="btn btn--ghost block disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        Confirm index complete
                      </button>
                    ) : null}
                    {reviewButtons('document', document.document_id, document.document_name)}
                  </div>
                </div>
              </article>
            );
          })}
        </section>
      </div>
    </RoleStandaloneView>
  );
}
