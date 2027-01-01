'use client';

import { useEffect, useMemo, useState } from 'react';
import { flushSync } from 'react-dom';
import Link from 'next/link';
import DevelopmentPipelineBanner from '@/components/DevelopmentPipelineBanner';
import { useRoomLook } from '@/components/look/roomLook';
import { readRoleSession, subscribeRoleSession } from '@/components/roleSession';
import ShadowChatButton from '@/components/ShadowChatButton';
import { apiBase } from '@/lib/apiBase';
import { SIGNED_OUT_KEY } from '@/src/lib/gymTabletMark';
import { sessionChangeRunning, sessionChanging, subscribeSessionChange } from '@/src/lib/sessionChanged';
import type { KnowledgeLadderRead } from '@/src/server/pilot/knowledgeLadderReader';
import KnowledgeLadderCard, { ladderSubjects } from './KnowledgeLadderCard';
import s from './RedString.module.css';

interface ShadowKnowledgeNode {
  type: 'Observation' | 'Pattern' | 'Finding' | 'Validated Lesson';
  title: string;
  source_event_name: string;
  entity_type: string;
  // Null for a non-staff reader unless the type's id is theirs to have (#1558).
  entity_id: string | null;
  review_state: 'pending_review' | 'approved' | 'rejected' | 'promoted' | 'unknown';
  created_at: string;
}

/* Law 3: a review state is a queue outcome, so it rides the status ladder with
   glyph + uppercase label rather than a bare lowercase word. 'unknown' is not
   an outcome and stays off the saturated rungs. */
const REVIEW_STATE_BADGES: Record<ShadowKnowledgeNode['review_state'], { className: string; glyph: string; label: string }> = {
  pending_review: { className: 'badge badge--monitor', glyph: '◉', label: 'Pending Review' },
  approved: { className: 'badge badge--cleared', glyph: '✓', label: 'Approved' },
  rejected: { className: 'badge badge--restricted', glyph: '▲', label: 'Rejected' },
  promoted: { className: 'badge badge--cleared', glyph: '✓', label: 'Promoted' },
  /* The sheet's own administrative rung (badge--filed) replaced the
     hand-rolled chip this entry used to carry -- same ◌, same job. */
  unknown: { className: 'badge badge--filed', glyph: '◌', label: 'Unknown' },
};

/**
 * The read window, named once so the request and what the plaque calls itself
 * cannot drift apart.
 *
 * It caps EVENTS, not nodes: getShadowKnowledgeProjection reads this many
 * shadow_events newest-first and then drops the ones that are not SHADOW,
 * INTAKE or AUDIT events, so what comes back is the nodes among the newest
 * events -- never a count of the nodes this organization holds.
 */
const PROJECTION_READ_LIMIT = 120;

// A session ended elsewhere (it ran out, or was revoked from another device) sends no notice here, so a page left in
// view asks again this often, as SignedInName.tsx does.
const REFRESH_MS = 5 * 60 * 1000;

export default function KnowledgeGraphPage() {
  // The page's own drawing in the new look: the wall of cards and red string. One page, two drawings: the reads and the
  // words are the same lines below. A string is drawn only where the page itself says two things belong together, which
  // here is one athlete's one behaviour (KnowledgeLadderCard); the four streams are four lists, and no string joins them.
  const newLook = useRoomLook('redString') === 'new';
  const hang = (old: string, wall: string, card = false) =>
    newLook ? { className: wall, ...(card ? { 'data-paper': true, 'data-own': true } : {}) } : { className: old };
  const [nodes, setNodes] = useState<ShadowKnowledgeNode[]>([]);
  const [errorMessage, setErrorMessage] = useState('');
  // Present only when the server sends it: staff, with the knowledge ladder reader switched on.
  const [ladder, setLadder] = useState<KnowledgeLadderRead | null>(null);
  // Before the projection resolved, this page asserted "No SHADOW knowledge
  // projection data exists for this organization yet" -- a claim about the
  // organization made while the request was still open. Same fix /research
  // already carries.
  const [projectionLoading, setProjectionLoading] = useState(true);

  /* What is on screen belongs to the session that asked for it. It is dropped as the page is hidden or put away (so a
     restored or returning page has nothing old to paint), and whenever this window or another one says the session is
     changing (sessionChanged.ts). It is asked for again on return, or once the change has ended, so the server checks
     access again. Only the newest request's answer is used. */
  useEffect(() => {
    let latest = 0;
    // The read now out, if any.
    let controller: AbortController | null = null;
    // The screen is cleared and nothing has been asked yet.
    let waiting = false;
    // Set by leaving (blur, hidden, pagehide) and by a read put off. The first return event after it reads; the others
    // of that return do not.
    let away = false;
    // The header saves the session it finds right after mount: the one the first read was made with, not a change.
    let sessionKnown = readRoleSession() !== null;

    // This browser lets the window hear no other one, so it shows staff data only while it has focus.
    const deaf = () => sessionChanging() && !sessionChangeRunning();

    const stopReading = () => {
      latest += 1;
      controller?.abort();
    };
    const drop = () => {
      stopReading();
      waiting = true;
      setNodes([]);
      setLadder(null);
      setErrorMessage('');
      setProjectionLoading(true);
    };

    const load = async (why: 'change' | 'return' | 'refresh') => {
      if (why === 'refresh') {
        if (waiting) return;
        // Nobody is known to have changed, so what is being read stays until the server answers, unless the last read
        // was never answered.
        if (controller) drop();
      } else {
        drop();
        // A hidden page asks when it is seen. While a session change is running the server may still answer for the
        // session before it: its end asks, and so does a return, which does not wait for an end that may never come.
        if (document.visibilityState === 'hidden' || (why !== 'return' && sessionChangeRunning()) || (deaf() && !document.hasFocus())) {
          away = true;
          return;
        }
      }
      waiting = false;
      const mine = latest;
      controller = new AbortController();
      try {
        const response = await fetch(`${apiBase()}/api/pilot/shadow/knowledge-projection`, {
          credentials: 'include',
          cache: 'no-store',
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ limit: PROJECTION_READ_LIMIT }),
          signal: controller.signal,
        });

        if (!response.ok) {
          throw new Error('Unable to load SHADOW knowledge projection.');
        }

        const payload = (await response.json()) as { items?: ShadowKnowledgeNode[]; ladder?: KnowledgeLadderRead };
        if (mine !== latest) return;
        setNodes(payload.items ?? []);
        setLadder(payload.ladder ?? null);
        setErrorMessage('');
      } catch (error) {
        if (mine !== latest) return;
        setNodes([]);
        setLadder(null);
        setErrorMessage(error instanceof Error ? error.message : 'Unable to load SHADOW knowledge projection.');
      }
      controller = null;
      setProjectionLoading(false);
    };

    const onPageHide = () => {
      away = true;
      // Flushed: the page may be frozen the moment the handler returns, before an ordinary render.
      flushSync(drop);
    };
    const onLeave = () => {
      if (deaf()) onPageHide();
      else away = true;
    };
    const onReturn = () => {
      if (!away || document.visibilityState !== 'visible') return;
      away = false;
      void load('return');
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') onPageHide();
      else onReturn();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) onReturn();
    };
    // Flushed for the same reason as leaving: the cards are gone when the handler returns, not at a later render.
    const onNotice = () => {
      flushSync(drop);
      void load('change');
    };
    const onSession = () => {
      const session = readRoleSession();
      const firstSeen = !sessionKnown && session !== null;
      sessionKnown ||= session !== null;
      if (!firstSeen) onNotice();
    };
    // Another window was told that nobody is signed in, or signed somebody in.
    const onStorage = (event: StorageEvent) => {
      if (event.key === SIGNED_OUT_KEY && event.newValue) onNotice();
    };
    // Before the listeners below: its own focus and visibility listeners stop waiting for a change's end first.
    const unsubscribeChange = subscribeSessionChange(onNotice);
    const unsubscribe = subscribeRoleSession(onSession);
    window.addEventListener('storage', onStorage);
    window.addEventListener('blur', onLeave);
    window.addEventListener('focus', onReturn);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    document.addEventListener('visibilitychange', onVisibility);
    const timer = window.setInterval(() => void load('refresh'), REFRESH_MS);
    void load('change');

    return () => {
      stopReading();
      window.clearInterval(timer);
      unsubscribeChange();
      unsubscribe();
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('blur', onLeave);
      window.removeEventListener('focus', onReturn);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const grouped = useMemo(() => {
    return {
      observation: nodes.filter((item) => item.type === 'Observation'),
      pattern: nodes.filter((item) => item.type === 'Pattern'),
      finding: nodes.filter((item) => item.type === 'Finding'),
      validated: nodes.filter((item) => item.type === 'Validated Lesson'),
    };
  }, [nodes]);

  const patterns = useMemo(() => ladderSubjects(ladder?.items ?? []), [ladder]);
  const shownCount = nodes.length + patterns.length;

  /* NOT 'Node Count'. This plaque row renders above the loading and error
     sections below, so String(nodes.length) put a measured-looking NODE COUNT:
     0 on screen while the request was still open AND after it failed -- and
     even on a good read it is the number of nodes SHOWN, out of a capped,
     event-filtered window (see PROJECTION_READ_LIMIT), not a count of what the
     organization holds. Both halves of the fix are /audit's, on the same
     plaque row of the same pipeline: it names the figure 'Events Shown' and
     withholds it as '--' until the read has actually answered. */
  const stats = [
    { label: 'Current Stage', value: 'Knowledge Graph' },
    { label: 'Source', value: 'SHADOW Projection' },
    {
      label: 'Nodes Shown',
      value: !projectionLoading && !errorMessage ? String(shownCount) : '--',
    },
    { label: 'Mode', value: 'Read Model' },
  ];

  return (
    /* Room--file: the research wall -- cork, gooseneck light. Each knowledge
       stream is a column of paper records pinned to it. */
    <main className="room room--file min-h-screen bg-[var(--hide-950)]">
      <header {...hang('mat-leather--raised border-b border-[color:rgb(var(--brass-400-rgb)_/_.22)] px-[var(--s5)] py-[var(--s5)]', s.masthead)}>
        <div {...hang('mx-auto flex w-full max-w-[1200px] flex-wrap items-end justify-between gap-[var(--s4)]', s.top)}>
          <div>
            <p className="t-eyebrow">Knowledge Graph</p>
            <h1 className="t-command mt-[var(--s2)]" style={newLook ? undefined : { fontSize: 'var(--t-xl)' }}>
              Concept Relationship Map
            </h1>
            <p className="t-body mt-[var(--s3)] max-w-[64ch]">
              SHADOW event-derived knowledge projection for observation, pattern, finding, and validated lesson streams.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-[var(--s3)]">
            <ShadowChatButton context="Knowledge Graph" />
            <Link href="/research" className="btn btn--ghost">
              Research Inbox
            </Link>
            <Link href="/evidence" className="btn btn--ghost">
              Evidence Review Queue
            </Link>
            <Link href="/simulator" className="btn btn--ghost">
              Validation Sandbox
            </Link>
          </div>
        </div>
      </header>

      <div {...hang('mx-auto w-full max-w-[1200px] space-y-[var(--s5)] p-[var(--s5)]', s.room)}>
        <DevelopmentPipelineBanner currentStage="knowledge" />

        <section aria-label="Knowledge graph status" className="flex flex-wrap gap-[var(--s3)]">
          {stats.map((item) => (
            <span key={item.label} className="plaque">
              {item.label.toUpperCase()}: {item.value.toUpperCase()}
            </span>
          ))}
        </section>

        {errorMessage ? (
          <section role="alert" {...hang('mat-leather rounded-[var(--r-md)] border-2 border-[color:var(--restricted)] p-[var(--s4)]', s.failed, true)}>
            <span className="badge badge--restricted">
              <i>▲</i>Projection Unavailable
            </span>
            <p className="t-body mt-[var(--s3)]">{errorMessage}</p>
          </section>
        ) : null}

        {!errorMessage && projectionLoading ? (
          <section aria-busy="true" {...hang('mat-paper note-torn rounded-[var(--r-sm)] p-[var(--s5)]', s.slip, true)}>
            {/* .working pins --brass-300 (tuned for leather, ~1.2:1 on paper).
                --brass-800 is the rung .mat-paper already restates .t-eyebrow
                to for the same reason; the ◴ glyph is a ::before on this
                element, so the ink is set here rather than on a child. */}
            <span className="working" style={{ color: 'var(--brass-800)' }}>Loading knowledge projection...</span>
          </section>
        ) : null}

        {!errorMessage && !projectionLoading && shownCount === 0 ? (
          <section {...hang('mat-paper note-torn rounded-[var(--r-sm)] p-[var(--s5)]', s.slip, true)}>
            <p {...hang('font-mono text-[length:var(--t-xs)] font-bold uppercase tracking-[0.13em] text-[color:var(--hide-600)]', s.kind)}>Empty State</p>
            <p {...hang('t-typed mt-[var(--s2)] text-[length:var(--t-sm)]', s.line)}>
              No SHADOW knowledge projection data exists for this organization yet.
            </p>
          </section>
        ) : null}

        {/* Observation -> Pattern -> Finding -> Validated Lesson is a
            direction of travel, which is the room's stated motion. A 2x2 block
            hid it: the reader had to know the order to see one. Four columns
            read left to right and put the order on screen. */}
        <div {...hang('grid gap-[var(--s5)] sm:grid-cols-2 lg:grid-cols-4', `${s.board} ${s.streams} ${projectionLoading || errorMessage ? s.covered : ''}`)}>
          {[
            { title: 'Observation', items: grouped.observation },
            { title: 'Pattern', items: grouped.pattern },
            { title: 'Finding', items: grouped.finding },
            { title: 'Validated Lesson', items: grouped.validated },
          ].map((group) => (
            <section key={group.title} {...hang('mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]', s.stream)}>
              <h2 {...(newLook ? { className: s.tape, 'data-paper': true } : { className: 't-command', style: { fontSize: 'var(--t-md)' } })}>
                {group.title}
              </h2>
              {/* "No items." is a claim about the projection, so it waits for a
                  read that answered. Under a failed read every column was
                  empty by construction and said so four times beneath the
                  alert (the #991 class). */}
              {group.title === 'Pattern' && patterns.length > 0 ? (
                <div {...hang('mt-[var(--s4)] space-y-[var(--s3)]', s.pinned)}>
                  {patterns.map((subject) => (
                    <KnowledgeLadderCard key={subject.key} subject={subject} strung={newLook} />
                  ))}
                  {ladder?.truncated ? (
                    <p {...hang('t-muted', s.slip, true)}>Only the most recent saved records are shown. Older ones may be missing.</p>
                  ) : null}
                </div>
              ) : null}
              {group.items.length === 0 ? (
                group.title === 'Pattern' && patterns.length > 0 ? null : errorMessage ? (
                  <p {...hang('t-muted mt-[var(--s3)]', s.slip, true)}>Not available.</p>
                ) : projectionLoading ? null : (
                  <p {...hang('t-muted mt-[var(--s3)]', s.slip, true)}>No items.</p>
                )
              ) : (
                <div {...hang('mt-[var(--s4)] space-y-[var(--s3)]', s.pinned)}>
                  {group.items.map((item, index) => {
                    const badge = REVIEW_STATE_BADGES[item.review_state];
                    return (
                      <article
                        key={`${item.entity_type}-${item.entity_id ?? index}-${item.created_at}`}
                        {...hang('relative mat-paper rounded-[var(--r-sm)] p-[var(--s4)]', s.card, true)}
                      >
                        <span className={newLook ? s.pin : 'pin pin--brass'} aria-hidden="true" />
                        <div {...hang('flex flex-wrap items-start justify-between gap-[var(--s3)]', s.says)}>
                          <p {...hang('t-typed text-[length:var(--t-sm)] font-bold', s.title)}>{item.title}</p>
                          <span className={badge.className}>
                            <i>{badge.glyph}</i>
                            {badge.label}
                          </span>
                        </div>
                        {/* Law 4: entity identifiers are auditable records -- mono voice. */}
                        {/* The ink goes on a child span. `!text-[...]` is the
                            v3 important-modifier form and Tailwind v4 emits
                            nothing for it, so .t-data's bone-200 stayed on the
                            paper slip at about 1.05:1. A span carries no
                            .t-data of its own, so its utility wins -- the same
                            fix /evidence documents for .t-body. */}
                        <p {...hang('t-data mt-[var(--s2)]', s.line)}>
                          <span className="text-[color:var(--hide-800)]">
                            {item.entity_id === null ? item.entity_type : `${item.entity_type} / ${item.entity_id}`}
                          </span>
                        </p>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          ))}
        </div>

        {!errorMessage && !projectionLoading && nodes.length > 0 ? (
          <p {...hang('t-muted', s.window)}>
            Observations are projected from the {PROJECTION_READ_LIMIT} most recent SHADOW events, so an older
            history may sit behind them. Patterns, findings and validated lessons are not read from events.
          </p>
        ) : null}
      </div>
    </main>
  );
}
