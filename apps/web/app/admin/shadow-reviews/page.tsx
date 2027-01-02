"use client";

import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { useRoomLook } from '@/components/look/roomLook';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import { apiBase } from '@/lib/apiBase';
import { formatGymDateTimeShort } from '@/src/lib/gymTime';
import { roleWords } from '@/src/shared/roleWords';

import { useAnswerInSight } from '../answerInSight';
import { type Held, inPlace, useKeyboardOnRow } from '../heldRows';
import s from './Clipboards.module.css';

/**
 * The screen the SHADOW human-review queue never had.
 *
 * WHY THIS EXISTS. The platform writes a ticket to
 * pilot.shadow_human_review_queue for three classes of event, and a ticket is
 * not always a refusal:
 *
 *   - REQUEST-RISK. The classifier marked a member's message high-risk. One
 *     ticket, however the request then went: withheld, answered with a fixed
 *     line, answered by the model, queued for the background worker, or
 *     turned away by a limit or an unavailable mode. Written by the chat
 *     route.
 *   - GENERATED-RESPONSE SAFETY. An answer the model generated was withheld
 *     or replaced by the safety boundary, or asked for a human look, whatever
 *     the question was. Written by the chat route and by the async job
 *     processor.
 *   - OPERATIONAL / FILTER ROWS that already existed, such as the notice
 *     shown when the Library holds no evidence. Not a safety event.
 *
 * When the classifier reads chest_pain, fainting, loss_of_consciousness or
 * urgent_personal_symptom, the chat route writes its tickets at severity
 * 'critical'; the async job processor always writes at 'high'.
 *
 * The route to read and triage those tickets
 * (app/api/pilot/shadow/reviews, GET + PATCH) shipped with them and was
 * correct. Nothing ever called it. The SHADOW admin console fetches thirteen
 * endpoints and this was not among them -- /api/pilot/shadow/review-projection,
 * which it does fetch, is a different queue entirely (intake cases and
 * documents). /api/pilot/shadow/metrics counted these rows without showing one.
 *
 * So the escalation fired, the record was durable and correct, and no human was
 * ever shown it. This page is the missing half.
 *
 * WHAT IT SHOWS OF THE MEMBER'S WORDS: THE ONE EXCHANGE, ON REQUEST, AUDITED.
 * The queue row itself stores a category, a severity, a one-line summary and a
 * small metadata object -- classification, safety reasons, whether the session
 * was athlete-scoped -- and not the member's words. Behind a ticket the
 * reviewer may open exactly the flagged question and its answer
 * (OD-2026-10-07-009 question card 2 item 4, Jason: "That one exchange"),
 * labelled with the asker's role and age band, and nothing else from the chat.
 * The server bounds that read to the one ticket (GET ?reviewId=) and records
 * who read whose exchange in pilot.audit_events before returning it; this page
 * never fetches a conversation, never links to one, and says on the control
 * that the read is recorded. A ticket that cannot name its exchange (written
 * when the request was throttled or queued, or before the async processor
 * recorded its message, or after the chat was purged) says "exchange not
 * recorded".
 *
 * WHO A TICKET IS ABOUT is printed by the name the gym recorded and the role, both resolved by
 * the server in the session's gym (listHumanReviews), and the age band when the person's athlete
 * record gives one; with no recorded name, the role and "name not recorded". The same, without
 * an age band, for whoever last touched it. No login or account id is printed, and the server
 * sends none (in this app the account id is the login address).
 *
 * ORDERING is the server's, not this page's: listHumanReviews sorts
 * critical -> high -> moderate, then oldest first within a severity. The oldest
 * critical ticket is the first row on screen, which is the only ordering a
 * triage queue can defensibly have.
 *
 * PAGING. The server sends at most 200 tickets a read (SHADOW_REVIEW_PAGE_SIZE)
 * and, on a full page, the id of the last one as nextCursor. "Show the next 200"
 * asks for the tickets after it (?after=), on either list, and adds them below
 * the ones shown, so no ticket is out of reach however long a list grows. A
 * triage decision re-reads from the first page, as it always has.
 *
 * TWO LISTS (OD-2026-12-20-002, Jason: "b"). Each account has an hourly
 * allowance of human-review tickets. A ticket that comes in after it is used up
 * is kept on a separate Overflow list (GET ?list=overflow) instead of being
 * dropped, where an existing limit bounds it (OD-2026-09-30-005): Film Study
 * tickets, and requests sent past the chat limits, are still only logged, and
 * the line on screen says so. An Overflow ticket takes no allowance slot,
 * nothing alerts anyone about it, and the gym office count does not include it. The status tabs work on whichever list
 * is chosen, and an overflow ticket has the same exchange read and the same
 * three actions as any other, so it stays open until a person handles it.
 */

type ReviewStatus = 'open' | 'in_review' | 'resolved' | 'dismissed';
type ReviewList = 'review' | 'overflow';
type Severity = 'critical' | 'high' | 'moderate';

interface HumanReview {
  review_id: string;
  conversation_id: string | null;
  category: string;
  severity: Severity;
  summary: string;
  status: ReviewStatus;
  metadata: Record<string, unknown> | null;
  /** Whether anyone has touched the ticket. The server sends no account id: in this app it is the login. */
  reviewed: boolean;
  reviewed_at: string | null;
  created_at: string;
  /** The recorded name and role of the person the ticket is about, resolved by the server in the session's gym. */
  account_name?: string | null;
  account_role?: string | null;
  /** Only when the person's athlete record carries a date of birth; null for everyone else. */
  account_age_band?: 'under_18' | 'adult' | 'age_not_on_record' | null;
  /** The same for whoever last touched the ticket. */
  reviewer_name?: string | null;
  reviewer_role?: string | null;
}

interface ExchangeMessage {
  messageId: string;
  content: string;
  createdAt: string;
}

/** Mirrors ShadowReviewExchange in shadowConversations.ts. */
type ReviewExchange =
  | {
      recorded: true;
      subject: { role: string | null; ageBand: 'under_18' | 'adult' | 'age_not_on_record' };
      userMessage: ExchangeMessage | null;
      assistantMessage: ExchangeMessage & { responseState: 'ok' | 'filtered' | null };
    }
  | { recorded: false; reason: string };

type ExchangeState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'loaded'; exchange: ReviewExchange };

const AGE_BAND_LABEL: Record<'under_18' | 'adult' | 'age_not_on_record', string> = {
  under_18: 'under 18',
  adult: '18 or over',
  age_not_on_record: 'age not on record',
};

/**
 * The age band as a reviewer should read it. An athlete with no date of birth
 * on record is treated as under 18 (wallDisplay.isMinor), and the label says
 * so; a coach, parent or other staff account has no athlete record at all,
 * and "treated as under 18" would be a false statement about an adult.
 */
function ageBandLabel(role: string | null, ageBand: 'under_18' | 'adult' | 'age_not_on_record'): string {
  if (ageBand === 'age_not_on_record' && role === 'athlete') {
    return 'age not on record — treated as under 18';
  }
  return AGE_BAND_LABEL[ageBand];
}

const STATUS_TABS: { value: ReviewStatus; label: string }[] = [
  { value: 'open', label: 'Open' },
  { value: 'in_review', label: 'In review' },
  { value: 'resolved', label: 'Resolved' },
  { value: 'dismissed', label: 'Dismissed' },
];

const LIST_TABS: { value: ReviewList; label: string }[] = [
  { value: 'review', label: 'Review' },
  { value: 'overflow', label: 'Overflow' },
];

/** Shown while the Overflow list is chosen (OD-2026-12-20-002). It says nobody was alerted, because nobody was. */
const OVERFLOW_EXPLAINED =
  "Overflow holds tickets that came in after the account's hourly review allowance was used up. They are not in the gym office count, and nothing alerted anyone when they arrived. Each stays open until someone handles it. Not every ticket past the allowance appears here: Film Study tickets, and messages sent after the chat speed limit was reached, are kept only in the server log.";

/**
 * A next page that failed, or came back in a shape this page cannot read. The
 * route's own refusal ("Unsupported review cursor", when the row the page was
 * paging from has since been purged) would tell a reviewer nothing they can act on.
 */
const NEXT_PAGE_FAILED = 'Could not load the next tickets. Reload the page to start the list again.';

/**
 * The normal list keeps exactly the request it always made, so the gym office
 * count (GymOfficeQueues.tsx, ?status=open) and this page still read the same
 * list. Only the Overflow list names itself.
 */
function listUrl(which: ReviewStatus, list: ReviewList): string {
  const base = `${apiBase()}/api/pilot/shadow/reviews?status=${encodeURIComponent(which)}`;
  return list === 'overflow' ? `${base}&list=overflow` : base;
}

function emptyText(status: ReviewStatus, list: ReviewList): string {
  if (list === 'overflow') {
    return status === 'open' ? 'Nothing in Overflow.' : `No ${status.replace('_', ' ')} tickets in Overflow.`;
  }
  return status === 'open'
    ? 'Nothing waiting. Tickets appear when SHADOW sends a chat or generated result for human review.'
    : `No ${status.replace('_', ' ')} tickets.`;
}

/**
 * Severity is the whole point of the ordering, so it is rendered as a word and
 * a colour rather than a colour alone -- a reviewer scanning on a phone in a
 * gym should not have to distinguish two similar reds.
 *
 * The rung and glyph are the design system's badge ladder, the same one
 * /admin/compliance-center uses for violation severity: critical and high ->
 * restricted (a symptom ticket is not a medical stop, OD-2026-10-03-017 and
 * OW25-48 A; the word tells them apart), moderate -> monitor. This page first named its own
 * classes (severity-critical, ticket, tabs ...) that no stylesheet ever
 * defined, so it rendered unstyled until it moved onto the shared ones.
 */
const SEVERITY_STYLE: Record<Severity, { label: string; rung: string; glyph: string }> = {
  critical: { label: 'CRITICAL', rung: 'badge--restricted', glyph: '▲' },
  high: { label: 'HIGH', rung: 'badge--restricted', glyph: '▲' },
  moderate: { label: 'MODERATE', rung: 'badge--monitor', glyph: '◉' },
};

/**
 * Who a ticket is about, or who last touched it: the name the gym recorded and the role
 * (roleWords, the words the People page prints), then the age band when the person's athlete
 * record gives one (ageBandLabel, as the exchange panel words it). With no recorded name it says
 * so beside the role. Never the login or the account id: the route sends the name already
 * resolved, and this page prints nothing else to say who someone is.
 */
function personLabel(
  name: string | null | undefined,
  role: string | null | undefined,
  ageBand?: 'under_18' | 'adult' | 'age_not_on_record' | null,
): string {
  const roleText = roleWords(role) || 'Role not recorded';
  const recorded = name?.trim();
  const who = recorded ? `${recorded} · ${roleText}` : `${roleText} · name not recorded`;
  return ageBand && AGE_BAND_LABEL[ageBand] ? `${who} · ${ageBandLabel(role ?? null, ageBand)}` : who;
}

function formatWhen(value: string | null): string {
  if (!value) return '--';
  return formatGymDateTimeShort(value) ?? value;
}

/** Which ticket words are about, when they stand anywhere but on it: what its own row says of it. */
const ticketNamed = (review: HumanReview) =>
  `${review.category.replace(/_/g, ' ')} · ${formatWhen(review.created_at)} · ${personLabel(review.account_name, review.account_role, review.account_age_band)}`;

/** What a refusal on this page is about: the next 200, or the one ticket that was pressed. */
interface PageError { readonly text: string; readonly about: 'next' | 'ticket' }

/** In the new look a ticket's facts stand down the side of its form. */
function Side({ on, children }: { readonly on: boolean; readonly children: ReactNode }) {
  return on ? <div className={s.side}>{children}</div> : <>{children}</>;
}

function ShadowReviewsConsole() {
  const boards = useRoomLook('shadowReviews') === 'new';
  const { pressed, answered } = useAnswerInSight();
  const [status, setStatus] = useState<ReviewStatus>('open');
  const [list, setList] = useState<ReviewList>('review');
  const [reviews, setReviews] = useState<HumanReview[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<PageError | null>(null);
  /** Why the list on screen could not be read. It stands until a list is read, whatever another ticket is told meanwhile:
      an empty wall nobody could read is never called empty. */
  const [unread, setUnread] = useState<string | null>(null);
  /** The tickets whose decision is out. More than one can be, and each waits for its own answer. */
  const [pending, setPending] = useState<readonly string[]>([]);
  /** The new look says a refused decision on the ticket that was refused, so each keeps its own. */
  /** New look: each ticket that was pressed in its place, and the status it was given once that is taken. */
  const [held, setHeld] = useState<Record<string, Held<HumanReview> & { readonly given: ReviewStatus | null; readonly tall: number }>>({});
  const wall = useRef<HTMLUListElement>(null);
  const [refused, setRefused] = useState<Record<string, { readonly name: string; readonly text: string }>>({});
  /** The last shown ticket's id when the server says more may follow; null when the list is complete. */
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  /**
   * The one exchange behind a ticket, keyed by ticket, loaded only when the
   * reviewer asks for it. Never pre-fetched: each open is an audited read of
   * a member's words, so it happens on a deliberate click and not on render.
   * Cleared when the tab changes, so a re-read is a second audited click.
   */
  const [exchanges, setExchanges] = useState<Record<string, ExchangeState>>({});
  /**
   * A tab change clears the panels; a read still in flight from before it
   * must not refill one. The epoch moves on each clear and a response from
   * an older epoch is dropped (the read was still audited: it was clicked).
   */
  const exchangeEpochRef = useRef(0);

  /**
   * Which fetch the page is currently willing to believe. Tabs make the reads
   * racy: click Open then Resolved quickly and the slower Open response can
   * land second, painting open tickets under the Resolved tab. On a
   * safeguarding queue that is not a cosmetic glitch -- it is a reviewer
   * reading unactioned criticals as already dealt with. Each load claims a
   * number and only the newest claim is allowed to write.
   */
  const requestRef = useRef(0);

  /**
   * The list and status on screen NOW, for work that finishes later. A decision
   * re-reads the list after its PATCH returns; by then the reviewer may have
   * switched, and re-reading the list chosen at click time would paint its rows
   * under the label of the list now chosen. Written in the switch handlers, so
   * it is current the moment a switch is clicked.
   */
  const selectionRef = useRef<{ status: ReviewStatus; list: ReviewList }>({ status: 'open', list: 'review' });

  /**
   * Nothing here sets state before the first await, deliberately: this runs
   * from an effect, and a synchronous setState in an effect cascades renders.
   * Entering the loading state is the caller's job -- the initial state covers
   * the first paint, and the tab handler covers every switch after it.
   */
  const load = useCallback(async (which: ReviewStatus, whichList: ReviewList) => {
    const ticket = requestRef.current + 1;
    requestRef.current = ticket;
    try {
      const response = await fetch(listUrl(which, whichList), { credentials: 'include' });
      const payload = await response.json() as { reviews?: HumanReview[]; nextCursor?: string | null; error?: string };
      if (ticket !== requestRef.current) return;
      if (!response.ok) {
        setUnread(payload.error || 'Could not load the review queue.');
        setError(null);
        setReviews([]);
        setNextCursor(null);
        return;
      }
      const listed = payload.reviews ?? [];
      setReviews(listed);
      setHeld((current) => Object.fromEntries(Object.entries(current).filter(([id, one]) => one.given === null || !listed.some((review) => review.review_id === id))));
      setNextCursor(payload.nextCursor ?? null);
      setUnread(null);
      setError(null);
    } catch {
      if (ticket !== requestRef.current) return;
      setUnread('Could not reach the review queue.');
      setError(null);
      setReviews([]);
      setNextCursor(null);
    } finally {
      if (ticket === requestRef.current) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, []);

  /**
   * The next page of the list on screen, added below the tickets already shown.
   * It claims a number like any load, so a page that lands after the reviewer
   * has switched list or status, or after a decision re-read the list, is
   * dropped. A failed read keeps the tickets shown and the button, so it can be
   * asked again.
   */
  const loadMore = useCallback(async () => {
    if (!nextCursor) return;
    pressed('next');
    const ticket = requestRef.current + 1;
    requestRef.current = ticket;
    setLoadingMore(true);
    try {
      const response = await fetch(
        `${listUrl(status, list)}&after=${encodeURIComponent(nextCursor)}`,
        { credentials: 'include' },
      );
      const payload = await response.json().catch(() => null) as { reviews?: HumanReview[]; nextCursor?: string | null } | null;
      if (ticket !== requestRef.current) return;
      // A refusal, or a page this screen cannot read: the rows shown and the
      // cursor stay, so the button can be asked again.
      if (!response.ok || !payload || !Array.isArray(payload.reviews)) {
        setError({ text: NEXT_PAGE_FAILED, about: 'next' });
        return;
      }
      const page = payload.reviews;
      setReviews((current) => [...current, ...page]);
      setNextCursor(payload.nextCursor ?? null);
      setError(null);
    } catch {
      if (ticket !== requestRef.current) return;
      setError({ text: 'Could not reach the review queue.', about: 'next' });
    } finally {
      if (ticket === requestRef.current) setLoadingMore(false);
    }
  }, [nextCursor, status, list, pressed]);

  // Awaited inside the effect rather than called bare, which is the shape the
  // set-state-in-effect rule reads as safe. It is not a formality here: `load`
  // really does reach its first await before it touches state, so no render
  // cascades off this effect.
  useEffect(() => {
    void (async () => {
      await load(status, list);
    })();
  }, [load, status, list]);

  // A switch of status or of list is the same event for the page: the rows on
  // screen belong to the old choice, so the panels close and the read restarts.
  function clearForSwitch() {
    setLoading(true);
    setLoadingMore(false);
    setNextCursor(null);
    setUnread(null);
    setError(null);
    setRefused({});
    setHeld({});
    exchangeEpochRef.current += 1;
    setExchanges({});
  }

  function selectStatus(next: ReviewStatus) {
    if (next === status) return;
    selectionRef.current = { ...selectionRef.current, status: next };
    clearForSwitch();
    setStatus(next);
  }

  function selectList(next: ReviewList) {
    if (next === list) return;
    selectionRef.current = { ...selectionRef.current, list: next };
    clearForSwitch();
    setList(next);
  }

  /**
   * One ticket, one request, by ticket id only. The route takes nothing else:
   * no message id, no conversation id. A failure is shown on the ticket and
   * the words are not; a second click is a second audited read.
   */
  const openExchange = useCallback(async (reviewId: string) => {
    const epoch = exchangeEpochRef.current;
    setExchanges((current) => ({ ...current, [reviewId]: { kind: 'loading' } }));
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/shadow/reviews?reviewId=${encodeURIComponent(reviewId)}`,
        { credentials: 'include' },
      );
      const payload = await response.json().catch(() => ({})) as { exchange?: ReviewExchange; error?: string };
      if (epoch !== exchangeEpochRef.current) return;
      if (!response.ok || !payload.exchange) {
        setExchanges((current) => ({
          ...current,
          [reviewId]: { kind: 'error', message: payload.error ?? 'Could not read this exchange.' },
        }));
        return;
      }
      setExchanges((current) => ({ ...current, [reviewId]: { kind: 'loaded', exchange: payload.exchange as ReviewExchange } }));
    } catch {
      if (epoch !== exchangeEpochRef.current) return;
      setExchanges((current) => ({
        ...current,
        [reviewId]: { kind: 'error', message: 'Could not reach the review queue.' },
      }));
    }
  }, []);

  /**
   * The three transitions the route accepts. 'open' is not among them: a ticket
   * becomes open by being written, and nothing re-opens one from here, so a
   * reviewer cannot quietly undo someone else's resolution.
   */
  const decide = useCallback(
    async (review: HumanReview, next: 'in_review' | 'resolved' | 'dismissed') => {
      const reviewId = review.review_id;
      const refuse = (text: string) => {
        setError({ text, about: 'ticket' });
        setRefused((current) => ({ ...current, [reviewId]: { name: ticketNamed(review), text } }));
      };
      pressed(reviewId);
      setPending((current) => [...current, reviewId]);
      setError(null);
      setRefused((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== reviewId)));
      try {
        const response = await fetch(`${apiBase()}/api/pilot/shadow/reviews`, {
          method: 'PATCH',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reviewId, status: next }),
        });
        if (!response.ok) {
          const payload = await response.json().catch(() => ({})) as { error?: string };
          refuse(payload.error ?? 'That change was refused.');
          return;
        }
        setHeld((current) => (current[reviewId] ? { ...current, [reviewId]: { ...current[reviewId], given: next } } : current));
        // The list on screen now, not the one chosen at click time (selectionRef).
        await load(selectionRef.current.status, selectionRef.current.list);
      } catch {
        refuse('Could not reach the review queue.');
      } finally {
        setPending((current) => current.filter((id) => id !== reviewId));
      }
    },
    [load, pressed],
  );

  // While another list or status is being read, the tickets still held are the last one's: none of them hangs under a
  // name that is not theirs, and none is counted.
  const shown = loading ? [] : reviews;
  const criticalCount = shown.filter((r) => r.severity === 'critical').length;
  // A ticket that was answered hangs where it hung, with the status it was given and nothing to press, until another list
  // or status is picked. The page counts it no more.
  const hung = inPlace(shown, (review) => review.review_id, held, (id) => held[id].given !== null || pending.includes(id) || id in refused);
  useKeyboardOnRow(wall, hung.filter((one) => held[one.id]?.given).map((one) => one.id));
  function press(review: HumanReview, next: 'in_review' | 'resolved' | 'dismissed') {
    if (boards) {
      const board = [...(wall.current?.children ?? [])].find((one) => one instanceof HTMLElement && one.dataset.rowKey === review.review_id);
      const tall = board instanceof HTMLElement ? board.offsetHeight : 0;
      setHeld((current) => ({ ...current, [review.review_id]: { row: review, order: hung.map((one) => one.id), given: null, tall } }));
    }
    void decide(review, next);
  }
  // The new look says a refusal where it was earned: on its ticket, or by "Show the next 200". One whose ticket is no
  // longer hung here (it was picked in another list, or the list was read again without it) stands above the list, named.
  const refusal = boards ? null : error?.text ?? null;
  const unhung = boards ? Object.entries(refused).filter(([id]) => !hung.some((one) => one.id === id)) : [];

  return (
    <div className={boards ? s.room : 'space-y-[var(--s5)]'}>
      <header className={boards ? s.top : 'mat-wood rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]'}>
        <h1
          className={boards ? undefined : 't-gothic text-[color:var(--bone-100)]'}
          style={boards ? undefined : { fontSize: 'var(--t-2xl)' }}
        >
          SHADOW Human Review
        </h1>
        <p className={boards ? undefined : 't-body mt-[var(--s3)] max-w-4xl'}>
          {'SHADOW chats sent for a human look. A ticket can come from a high-risk request, a generated answer that was withheld or replaced, or another route condition that needs review — not necessarily because SHADOW failed.'}
        </p>
      </header>

      {status === 'open' && criticalCount > 0 && (
        <p role="status" className="alert alert--warning">
          <span className="alert-icon" aria-hidden="true">▲</span>
          <span className="alert-msg">
            {criticalCount} critical {criticalCount === 1 ? 'ticket' : 'tickets'} waiting.
            Critical means the classifier read chest pain, fainting, loss of
            consciousness, or an urgent personal symptom.
          </span>
        </p>
      )}

      <nav
        className={boards ? s.lists : 'flex flex-wrap gap-[var(--s3)]'}
        aria-label="Which list"
      >
        {LIST_TABS.map((tab) => (
          <button
            key={tab.value}
            type="button"
            className={tab.value === list ? 'btn' : 'btn btn--ghost'}
            aria-pressed={tab.value === list}
            onClick={() => selectList(tab.value)}
          >
            {tab.label}
          </button>
        ))}
      </nav>

      {list === 'overflow' && <p className={boards ? s.slip : 't-body max-w-4xl'} data-paper={boards ? '' : undefined}>{OVERFLOW_EXPLAINED}</p>}

      <nav
        className={boards ? s.states : 'flex flex-wrap gap-[var(--s3)]'}
        aria-label="Review status"
      >
        {STATUS_TABS.map((tab) => (
          <button
            key={tab.value}
            type="button"
            className={tab.value === status ? 'btn' : 'btn btn--ghost'}
            aria-current={tab.value === status ? 'page' : undefined}
            onClick={() => selectStatus(tab.value)}
          >
            {tab.label}
          </button>
        ))}
      </nav>

      {[unread, refusal].map((says, line) => says && (
        <p key={line} role="alert" className="alert alert--warning">
          <span className="alert-icon" aria-hidden="true">▲</span>
          <span className="alert-msg">{says}</span>
        </p>
      ))}

      {unhung.map(([id, said]) => (
        <p key={id} role="alert" className="alert alert--warning">
          <span className="alert-icon" aria-hidden="true">▲</span>
          <span className="alert-msg">{said.name}: {said.text}</span>
        </p>
      ))}

      {loading && <p className={boards ? s.bare : 't-muted'} data-paper={boards ? '' : undefined}>Loading…</p>}


      <ul ref={wall} className={boards ? s.wall : 'space-y-[var(--s4)]'}>
        {hung.map(({ row: review, gone }) => {
          const given = held[review.review_id]?.given ?? null;
          const open = given === null && !gone && (review.status === 'open' || review.status === 'in_review');
          const severity = SEVERITY_STYLE[review.severity] ?? SEVERITY_STYLE.moderate;
          const busy = pending.includes(review.review_id);
          const exchange = exchanges[review.review_id];
          return (
            <li
              key={review.review_id}
              className={boards ? s.form : 'mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]'}
              data-paper={boards ? '' : undefined}
              data-row-key={boards ? review.review_id : undefined}
              tabIndex={boards ? -1 : undefined}
              // As tall as when it was pressed, so that no other ticket comes up into its place.
              style={given ? { minHeight: held[review.review_id].tall } : undefined}
            >
              <div className={boards ? s.head : 'flex flex-wrap items-center gap-[var(--s3)]'}>
                <span className={`badge ${severity.rung}`}>
                  <i aria-hidden="true">{severity.glyph}</i>{severity.label}
                </span>
                <span className={boards ? s.kind : 't-eyebrow'}>{review.category.replace(/_/g, ' ')}</span>
                <span className={boards ? s.when : 't-data'}>{formatWhen(review.created_at)}</span>
              </div>

              <p className={boards ? s.what : 't-body mt-[var(--s3)] font-semibold text-[color:var(--bone-100)]'}>{review.summary}</p>

              <Side on={boards}>
              <dl className={boards ? s.facts : 'mt-[var(--s3)] space-y-[var(--s2)]'}>
                <div>
                  <dt className="t-eyebrow">Person</dt>
                  <dd className="t-body">{personLabel(review.account_name, review.account_role, review.account_age_band)}</dd>
                </div>
                {review.reviewed && (
                  <div>
                    <dt className="t-eyebrow">Last touched by</dt>
                    <dd className="t-data">
                      {personLabel(review.reviewer_name, review.reviewer_role)} · {formatWhen(review.reviewed_at)}
                    </dd>
                  </div>
                )}
              </dl>

              {/*
                The metadata is rendered as-is and is small by construction --
                classification, safety reasons, session type, athlete-scoped
                flag. It carries no message text. Rendering it verbatim keeps
                this page honest about exactly what the platform recorded,
                rather than paraphrasing it into something that reads as more
                or less than it is.
              */}
              {review.metadata && Object.keys(review.metadata).length > 0 && (
                <details className={boards ? s.recorded : 'mt-[var(--s3)]'}>
                  <summary className={boards ? undefined : 't-eyebrow cursor-pointer'}>What the boundary recorded</summary>
                  <pre className={boards ? undefined : 't-data mt-[var(--s2)] overflow-x-auto'}>{JSON.stringify(review.metadata, null, 2)}</pre>
                </details>
              )}
              </Side>

              {/*
                The one exchange. A triage control, so it is offered on open
                and in-review tickets only: a closed ticket carries no controls
                and no door. Opened by a click, never on render; the server
                records the read against the signed-in admin before it
                returns a word. What is rendered is exactly the two messages
                the route returned and the asker's role and age band -- no
                conversation link, no neighbours, no transcript.
              */}
              {(open || (given !== null && exchange)) && (
              <section className={boards ? s.exchange : 'mt-[var(--s3)]'} aria-label="Flagged exchange">
                {!exchange && (
                  <button
                    type="button"
                    className="btn btn--ghost"
                    onClick={() => void openExchange(review.review_id)}
                  >
                    Read the flagged exchange — this read is recorded against your account
                  </button>
                )}
                {exchange?.kind === 'loading' && <p className={boards ? undefined : 't-muted'}>Reading the flagged exchange…</p>}
                {exchange?.kind === 'error' && (
                  <p role="alert" className="alert alert--warning">
                    <span className="alert-icon" aria-hidden="true">▲</span>
                    <span className="alert-msg">{exchange.message}</span>
                  </p>
                )}
                {exchange?.kind === 'loaded' && !exchange.exchange.recorded && (
                  <p className={boards ? undefined : 't-muted'}>Exchange not recorded — this ticket does not name a stored message.</p>
                )}
                {exchange?.kind === 'loaded' && exchange.exchange.recorded && (
                  <div className={boards ? s.carbon : 'mat-leather rounded-[var(--r-md)] p-[var(--s4)]'}>
                    <p className={boards ? undefined : 't-eyebrow'}>
                      Asked by: {(exchange.exchange.subject.role ?? 'unknown role').replace(/_/g, ' ')} · {ageBandLabel(exchange.exchange.subject.role, exchange.exchange.subject.ageBand)}
                    </p>
                    <dl className={boards ? undefined : 'mt-[var(--s3)] space-y-[var(--s3)]'}>
                      <div>
                        <dt className={boards ? undefined : 't-eyebrow'}>The question</dt>
                        <dd className={boards ? undefined : 't-body whitespace-pre-wrap'}>
                          {exchange.exchange.userMessage
                            ? exchange.exchange.userMessage.content
                            : 'The question is not stored.'}
                        </dd>
                      </div>
                      <div>
                        <dt className={boards ? undefined : 't-eyebrow'}>
                          {exchange.exchange.assistantMessage.responseState === 'filtered'
                            ? 'What SHADOW sent instead (the answer was withheld)'
                            : 'What SHADOW answered'}
                        </dt>
                        <dd className={boards ? undefined : 't-body whitespace-pre-wrap'}>{exchange.exchange.assistantMessage.content}</dd>
                      </div>
                    </dl>
                    <p className={boards ? undefined : 't-muted mt-[var(--s3)]'}>
                      {formatWhen(exchange.exchange.assistantMessage.createdAt)} · Only this exchange is shown. This read has been recorded.
                    </p>
                  </div>
                )}
              </section>
              )}

              {given && (
                <p ref={answered} data-about={review.review_id} role="status" className={s.given}>{STATUS_TABS.find((tab) => tab.value === given)?.label}</p>
              )}

              {open && (
                <div className={boards ? s.acts : 'mt-[var(--s4)] flex flex-wrap gap-[var(--s3)]'}>
                  {review.status === 'open' && (
                    <button
                      type="button"
                      className="btn btn--secondary"
                      disabled={busy}
                      onClick={() => press(review, 'in_review')}
                    >
                      I am looking at this
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() => press(review, 'resolved')}
                  >
                    Resolved — acted on in the gym
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost"
                    disabled={busy}
                    onClick={() => press(review, 'dismissed')}
                  >
                    Dismiss — nothing to act on
                  </button>
                </div>
              )}

              {boards && refused[review.review_id] && (
                <p ref={answered} data-about={review.review_id} role="alert" className={`alert alert--warning ${s.refused}`}>
                  <span className="alert-icon" aria-hidden="true">▲</span>
                  <span className="alert-msg">{refused[review.review_id].text}</span>
                </p>
              )}
            </li>
          );
        })}
      </ul>

      {!loading && reviews.length === 0 && !unread && !refusal && (
        <p className={boards ? s.bare : 't-muted'} data-paper={boards ? '' : undefined}>{emptyText(status, list)}</p>
      )}

      {!loading && nextCursor !== null && (
        <button
          type="button"
          className={boards ? `btn btn--ghost ${s.next}` : 'btn btn--ghost'}
          // Not while a decision is pending: its re-read replaces the rows, and a
          // page added to the rows before it would show the ticket just decided.
          disabled={loadingMore || pending.length > 0}
          onClick={() => void loadMore()}
        >
          Show the next 200
        </button>
      )}

      {boards && error?.about === 'next' && (
        <p ref={answered} data-about="next" role="alert" className="alert alert--warning">
          <span className="alert-icon" aria-hidden="true">▲</span>
          <span className="alert-msg">{error.text}</span>
        </p>
      )}
    </div>
  );
}

export default function ShadowReviewsPage() {
  return (
    <RoleStandaloneView
      roleLabel="Admin Workspace"
      routeLabel="/admin/shadow-reviews"
      allowedRoles={['admin']}
      showShellHeader={false}
      room="clinic"
    >
      <ShadowReviewsConsole />
    </RoleStandaloneView>
  );
}
