'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import { citationPopulationLines } from '@/components/shadowEvidenceDisplay';
import { apiBase } from '@/lib/apiBase';
import {
  askLibrary,
  claimStatusLabel,
  LibraryResearchError,
  type LibraryEvidenceItem,
} from '@/client/libraryResearch';
import { useRoomLook } from '@/components/look/roomLook';
import { formatGymClock24 } from '@/src/lib/gymTime';
import OperationsLink from '@/components/OperationsLink';
import { getRoleSessionSnapshot, subscribeRoleSession } from '@/components/roleSession';
import { visibleDoors } from '@/components/buildingMap';
import type { ClubRole } from '@/components/roleRoutes';

import s from '../ReadingDesk.module.css';

interface QAMessage {
  id: string;
  type: 'user' | 'system' | 'research';
  text: string;
  timestamp: string;
  source?: string;
  evidence?: LibraryEvidenceItem[];
}

interface ShadowResearchSignal {
  event_id: number;
  source_event_name: string;
  evidence_label: string | null;
  source_status: string;
  review_state: 'pending_review' | 'approved' | 'rejected' | 'promoted' | 'unknown';
}

/* A paper-ground caption label; the sheet's .t-label is tuned for leather. */
const PAPER_LABEL = 'font-mono text-[length:var(--t-xs)] font-bold uppercase tracking-[0.13em] text-[color:var(--hide-600)]';

/* /admin/shadow is open to administrators and the platform owner only
   (RoleStandaloneView allowedRoles on that page), so the link is offered only
   to them -- a parent or coach would be bounced to their own dashboard. Read
   from the same session store OperationsLink reads; null while it resolves is
   the closed side. This hides a door, it is not the gate. */
function mayOpenShadowAdmin(role: string | null): boolean {
  return role === 'admin' || role === 'platform_owner';
}

/* The same courtesy for Evidence Review Queue, read from its door: /evidence
   admits administrators and the platform owner, and this page also admits
   coaches, staff, volunteers, athletes and parents, whom it bounced (app scrub
   BOA-09; lane AS4-4D4E). This hides a link; /evidence keeps its own gate. */
function mayOpenEvidence(role: ClubRole | null): boolean {
  return visibleDoors(role).some((door) => door.href === '/evidence');
}

export default function ResearchQAChatPage() {
  // The page's own drawing in the new look: the reading desk. One page, two drawings: the reads, the actions and the words
  // are the same lines below. Whose words they are is drawn, too: what a person typed, what came from approved sources and
  // what the page itself says each lie on a paper of their own.
  const newLook = useRoomLook('researchDesk') === 'new';
  const hang = (old: string, desk: string, paper = false) =>
    newLook ? { className: desk, ...(paper ? { 'data-paper': true, 'data-own': true } : {}) } : { className: old };
  const session = useSyncExternalStore(subscribeRoleSession, getRoleSessionSnapshot, () => null);
  const [messages, setMessages] = useState<QAMessage[]>([
    {
      id: '0',
      type: 'system',
      text: "The Library searches your organization's approved evidence. Answers come only from sources a reviewer approved -- nothing here is generated or guessed. No match means the question gets logged as a research need.",
      timestamp: formatGymClock24(new Date(), { seconds: true }) ?? '',
    },
  ]);
  const [userInput, setUserInput] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const [researchNotes, setResearchNotes] = useState<string>('');
  const [shadowSignals, setShadowSignals] = useState<ShadowResearchSignal[]>([]);
  const [signalError, setSignalError] = useState('');
  // False until the stream has answered: the new look does not say there are none before that.
  const [signalsAnswered, setSignalsAnswered] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!newLook) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      return;
    }
    // The first message is there when the page opens, so nothing has come in yet. After that the newest one is brought into
    // sight by its beginning, clear of the app's bars, and only as far as it takes.
    if (messages.length < 2) return;
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    messagesEndRef.current?.previousElementSibling?.scrollIntoView({ block: 'nearest', behavior: calm ? 'auto' : 'smooth' });
  }, [messages, newLook]);

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/shadow/research-projection`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ limit: 20 }),
        });

        if (!response.ok) {
          throw new Error('Unable to load SHADOW research stream.');
        }

        const payload = (await response.json()) as { items?: ShadowResearchSignal[] };
        setShadowSignals(payload.items ?? []);
        setSignalError('');
      } catch (error) {
        setShadowSignals([]);
        setSignalError(error instanceof Error ? error.message : 'Unable to load SHADOW research stream.');
      } finally {
        setSignalsAnswered(true);
      }
    })();
  }, []);

  function addMessage(type: QAMessage['type'], text: string, source?: string, evidence?: LibraryEvidenceItem[]) {
    const newMessage: QAMessage = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      type,
      text,
      timestamp: formatGymClock24(new Date(), { seconds: true }) ?? '',
      source,
      evidence,
    };
    setMessages((prev) => [...prev, newMessage]);
  }

  // The Library answers from approved evidence or says plainly that it has
  // none -- the keyword if/else this replaces answered every question with
  // canned strings while the real chat pointed users here for evidence.
  async function handleSendMessage(e: React.SyntheticEvent<HTMLFormElement>) {
    e.preventDefault();
    const question = userInput.trim();
    if (!question || isSearching) return;

    addMessage('user', question);
    setUserInput('');
    setIsSearching(true);
    try {
      const result = await askLibrary(apiBase(), question);
      addMessage('research', result.answer, claimStatusLabel(result.status, result.confidenceLevel), result.evidence);
      if (result.researchRequirementId !== null) {
        addMessage(
          'system',
          `This gap is now research requirement #${result.researchRequirementId} -- it will show up in the research queue for staff to source.`,
        );
      }
    } catch (error) {
      const message = error instanceof LibraryResearchError
        ? error.safeMessage
        : 'The Library could not answer right now. Try again shortly.';
      addMessage('system', message);
    } finally {
      setIsSearching(false);
    }
  }

  // The note goes into this page's message list and nowhere else. There is no
  // notes table and no write, so the confirmation has to say so.
  function handleAddNote(e: React.SyntheticEvent<HTMLFormElement>) {
    e.preventDefault();
    const note = researchNotes.trim();
    if (!note) return;

    addMessage('user', `Note: ${note}`);
    addMessage(
      'system',
      'This note stays in this browser session only. It is not stored anywhere, and it is gone when you reload or leave the page.',
    );
    setResearchNotes('');
  }

  // When an answer came and how sure it is: under it in the old look, and in the new one before it, seen and heard.
  const howSure = (msg: QAMessage) => (
    <div {...hang('mt-[var(--s2)] flex items-center justify-between gap-[var(--s3)]', s.foot)}>
      <p {...hang('font-mono text-[length:var(--t-xs)] text-[color:var(--hide-600)]', '')}>{msg.timestamp}</p>
      {msg.source && <p {...hang(PAPER_LABEL, '')}>{msg.source}</p>}
    </div>
  );

  return (
    /* Room--file: the Library stands in the research room -- cork wall,
       gooseneck light. The conversation itself is a leather desk blotter and
       every answer from approved evidence arrives as a paper slip on it. The
       room is declared ONCE, by the shell's own <main>; this subtree must not
       restate .room--file.

       allowedRoles matches the two routes this page calls -- library/claims
       and research-projection -- both of which run on
       SHADOW_PROJECTION_READ_ROLES. /workspace already links The Library to
       staff and volunteers on exactly that reasoning, so narrowing this to the
       curator roles would lock out the audience the API grants. */
    <RoleStandaloneView
      roleLabel="The Library"
      routeLabel="/research/chat"
      allowedRoles={['athlete', 'coach', 'parent', 'admin', 'platform_owner', 'staff', 'volunteer']}
      room="file"
      showShellHeader={false}
    >
      <header {...hang('mat-leather--raised border-b border-[color:rgb(var(--brass-400-rgb)_/_.22)] px-[var(--s5)] py-[var(--s5)]', s.masthead)}>
        <div {...hang('mx-auto flex w-full max-w-[1200px] flex-wrap items-end justify-between gap-[var(--s4)]', s.top)}>
          <div>
            <p className="t-eyebrow">Research Lab</p>
            <h1 className="t-command mt-[var(--s2)]" style={newLook ? undefined : { fontSize: 'var(--t-xl)' }}>
              The Library
            </h1>
            <p {...hang('t-muted mt-[var(--s2)]', s.lead)}>Ask. Learn. Document. No fancy talk.</p>
          </div>
          {/* '● LIVE' was a static string: nothing here checks a connection,
              a session or a service, so the indicator was on whether or not
              anything was. Replaced with the one thing this header can state
              and the page enforces -- askLibrary answers from approved
              evidence or says it has none. */}
          <div {...hang('text-right', s.from)}>
            <p className="t-label">Answers Drawn From</p>
            <p className={newLook ? 'plaque' : 'plaque mt-[var(--s2)]'}>APPROVED EVIDENCE ONLY</p>
          </div>
        </div>
      </header>

      <div {...hang('mx-auto grid w-full max-w-[1200px] gap-[var(--s5)] p-[var(--s5)] lg:grid-cols-[var(--split-major)_var(--split-minor)]', `${s.room} ${s.split}`)}>
        {/* A riveted frame is Front Office furniture. The file room's is pins
            and dossiers, which is what /research and /research/review already
            stand on, so the conversation is a leather desk blotter pinned to
            the cork rather than a riveted case. */}
        <section aria-label="Library conversation" {...hang('relative self-start', s.desk)}>
          {newLook ? null : <span className="pin pin--brass" aria-hidden="true" />}
          <div {...hang('mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]', s.ground)}>
            {/* Messages */}
            <div
              role="log"
              aria-live="polite"
              aria-relevant="additions"
              {...hang('mb-[var(--s5)] max-h-[500px] space-y-[var(--s4)] overflow-y-auto pr-[var(--s2)]', s.said)}
            >
              {messages.map((msg) => (
                <div key={msg.id} {...hang(`flex gap-[var(--s3)] ${msg.type === 'user' ? 'justify-end' : 'justify-start'}`, msg.type === 'user' ? s.right : s.left)}>
                  {msg.type === 'research' ? (
                    /* An answer from approved evidence is a printed record --
                       a paper slip laid on the leather. */
                    <div {...hang('mat-paper max-w-[52ch] rounded-[var(--r-sm)] px-[var(--s4)] py-[var(--s3)]', `${s.answer} ${msg.evidence?.length ? '' : s.bare}`, true)}>
                      {newLook ? howSure(msg) : null}
                      <p {...hang('t-typed text-[length:var(--t-sm)] leading-relaxed', s.words)}>{msg.text}</p>
                      {msg.evidence?.length ? (
                        <div {...hang('mt-[var(--s3)] border-t border-[color:rgba(51,41,27,.26)] pt-[var(--s3)]', s.sources)}>
                          <p {...hang(PAPER_LABEL, s.kind)}>Sources</p>
                          <ul {...hang('mt-[var(--s2)] space-y-[var(--s2)]', '')}>
                            {msg.evidence.map((item, index) => (
                              <li key={`${msg.id}-ev-${index}`} {...hang('text-[length:var(--t-xs)] leading-relaxed', s.source)}>
                                <span {...hang('font-semibold', '')}>
                                  {item.sourceTitle} (tier {item.authorityTier}) — {item.documentName}
                                </span>
                                {/* Who the study was about and whether a reviewer confirmed it fits (D24, U2): a label, never a limit. */}
                                {citationPopulationLines(item).map((line) => (
                                  <span key={line} {...hang('mt-[var(--s1)] block opacity-80', '')}>{line}</span>
                                ))}
                                <span {...hang('mt-[var(--s1)] block opacity-80', '')}>“{item.snippet}”</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                      {newLook ? null : howSure(msg)}
                    </div>
                  ) : (
                    /* User questions and system notices stay on the leather:
                       raised hide for the asker, recessed dark for the desk
                       clerk's notes. */
                    <div
                      {...hang(`max-w-[52ch] rounded-[var(--r-sm)] px-[var(--s4)] py-[var(--s3)] ${
                        msg.type === 'user'
                          ? 'mat-leather--raised border border-[color:rgb(var(--brass-400-rgb)_/_.28)]'
                          : 'border border-[color:var(--hide-600)] bg-[rgba(0,0,0,.28)]'
                      }`, msg.type === 'user' ? s.asked : s.plate, msg.type === 'user')}
                    >
                      <p {...hang(`text-[length:var(--t-sm)] leading-relaxed ${msg.type === 'user' ? 'text-[color:var(--bone-100)]' : 'text-[color:var(--bone-300)]'}`, s.words)}>
                        {msg.text}
                      </p>
                      <div {...hang('mt-[var(--s2)] flex items-center justify-between gap-[var(--s3)]', s.foot)}>
                        <p {...hang('font-mono text-[length:var(--t-xs)] text-[color:var(--bone-400)]', '')}>{msg.timestamp}</p>
                        {msg.source && <p {...hang('t-label', '')}>{msg.source}</p>}
                      </div>
                    </div>
                  )}
                </div>
              ))}
              <div ref={messagesEndRef} />
            </div>

            {/* Input */}
            <form onSubmit={handleSendMessage} {...hang('flex flex-wrap gap-[var(--s3)]', s.hatch)}>
              {/* The dumbwaiter's doors are shut while a search is out, which the button beside them says in words. */}
              {newLook ? <span className={`${s.lift} ${isSearching ? s.shut : ''}`} aria-hidden="true" /> : null}
              <input
                type="text"
                value={userInput}
                onChange={(e) => setUserInput(e.target.value)}
                placeholder="Ask the Library -- answers come only from approved sources"
                disabled={isSearching}
                className={newLook ? 'input' : 'input min-w-[220px] flex-1'}
              />
              <button type="submit" disabled={isSearching} className="btn disabled:cursor-not-allowed disabled:opacity-60">
                {isSearching ? 'Searching…' : 'Ask'}
              </button>
            </form>
          </div>
        </section>

        {/* RIGHT PANEL: NOTES & LINKS */}
        <aside {...hang('space-y-[var(--s4)]', s.beside)}>
          {/* Research Notes */}
          <section {...hang('mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s4)]', s.magic)}>
            <h2 className="t-command" style={newLook ? undefined : { fontSize: 'var(--t-sm)' }}>Notes</h2>
            <p {...hang('t-muted mt-[var(--s2)]', '')}>Session scratchpad. Nothing typed here is stored.</p>
            <form onSubmit={handleAddNote} {...hang('mt-[var(--s3)] space-y-[var(--s3)]', s.film)}>
              <textarea
                value={researchNotes}
                onChange={(e) => setResearchNotes(e.target.value)}
                placeholder="Write your findings..."
                className={newLook ? 'textarea' : 'textarea h-[89px]'}
              />
              <button type="submit" className="btn btn--ghost w-full">
                Add Note To Transcript
              </button>
            </form>
          </section>

          {/* Quick Links */}
          <nav aria-label="Research navigation" {...hang('mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s4)]', s.drawers)}>
            <h2 {...hang('t-label', '')}>Navigate</h2>
            <div {...hang('mt-[var(--s3)] grid gap-[var(--s3)]', s.ways)}>
              <Link href="/research" className="btn btn--ghost justify-start">
                Research Inbox
              </Link>
              {mayOpenEvidence(session?.role ?? null) && (
                <Link href="/evidence" className="btn btn--ghost justify-start">
                  Evidence Review Queue
                </Link>
              )}
              <OperationsLink className="btn btn--ghost justify-start">
                Operations
              </OperationsLink>
              {mayOpenShadowAdmin(session?.role ?? null) && (
                <Link href="/admin/shadow" className="btn btn--ghost justify-start">
                  SHADOW Admin Console
                </Link>
              )}
            </div>
          </nav>

          <section {...hang('mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s4)]', s.stream)} {...(newLook ? { 'aria-busy': !signalsAnswered } : {})}>
            <h2 {...hang('t-label', '')}>SHADOW Research Stream</h2>
            {signalError ? <p {...hang('t-body mt-[var(--s3)]', '')}>{signalError}</p> : null}
            {!signalError && shadowSignals.length === 0 && (signalsAnswered || !newLook) ? (
              <p {...hang('t-muted mt-[var(--s3)]', '')}>No SHADOW research signals available.</p>
            ) : null}
            <div {...hang('mt-[var(--s3)] space-y-[var(--s3)]', s.signals)}>
              {shadowSignals.slice(0, 6).map((signal) => (
                <div key={signal.event_id} {...hang('mat-leather--raised rounded-[var(--r-sm)] px-[var(--s3)] py-[var(--s2)]', s.signal, true)}>
                  <p {...hang('t-body font-semibold text-[color:var(--bone-100)]', '')}>{signal.source_event_name}</p>
                  {/* Law 4: stream facts are records -- mono voice. */}
                  <p {...hang('t-data mt-[var(--s1)] text-[color:var(--bone-300)]', '')}>
                    Label: {signal.evidence_label || 'none'}
                    <span className="block">Source: {signal.source_status}</span>
                    <span className="block">State: {signal.review_state}</span>
                  </p>
                </div>
              ))}
            </div>
          </section>
        </aside>
      </div>
    </RoleStandaloneView>
  );
}
