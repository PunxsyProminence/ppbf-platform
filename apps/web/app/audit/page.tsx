'use client';

import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import Link from 'next/link';
import DevelopmentPipelineBanner from '@/components/DevelopmentPipelineBanner';
import { useRoomLook } from '@/components/look/roomLook';
import RoleSessionGate from '@/components/RoleSessionGate';
import ShadowChatButton from '@/components/ShadowChatButton';
import { getRoleSessionSnapshot, subscribeRoleSession } from '@/components/roleSession';
import { apiBase } from '@/lib/apiBase';
import { formatGymDateTimeShort } from '@/src/lib/gymTime';

import s from './TillTape.module.css';

interface AuditEvent {
  audit_id: string | number;
  event_type: string;
  actor_account_id: string | null;
  actor_role: string | null;
  entity_type: string;
  entity_id: string;
  details: Record<string, unknown> | null;
  created_at: string;
}

/** Where "Show older" starts: the last row shown, as the route named it. */
interface OlderPosition {
  before: string;
  before_id: string;
  /** The route's mark for the sign-in this trail was opened under. */
  trail: string;
}

interface Filter {
  entity_type: string;
  entity_id: string;
}

type LoadState = 'loading' | 'loaded' | 'failed' | 'refused' | 'dropped';
type OlderState = 'idle' | 'loading' | 'failed';

const PAGE_SIZE = 50;
const NO_FILTER: Filter = { entity_type: '', entity_id: '' };

type PageRead =
  | { kind: 'read'; events: AuditEvent[]; next: OlderPosition | null }
  | { kind: 'refused' }
  | { kind: 'dropped' }
  | { kind: 'failed' };

/** One page of the trail; null when the read was abandoned and must not be shown. */
async function readPage(filter: Filter, older: OlderPosition | null, signal: AbortSignal): Promise<PageRead | null> {
  try {
    const response = await fetch(`${apiBase()}/api/pilot/audit/get`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        limit: PAGE_SIZE,
        ...(filter.entity_type ? { entity_type: filter.entity_type } : {}),
        ...(filter.entity_id ? { entity_id: filter.entity_id } : {}),
        ...(older ?? {}),
      }),
      signal,
    });
    if (signal.aborted) return null;
    // A refused older page means the sign-in is not the one these rows were
    // read under, or may no longer read them: the rows go too.
    if (older && (response.status === 401 || response.status === 403)) return { kind: 'dropped' };
    // Naming a type this role may not read is refused by the route. That is
    // an answer about the filter, not a trail that could not be read.
    if (response.status === 403 && filter.entity_type) return { kind: 'refused' };
    if (!response.ok) return { kind: 'failed' };

    const payload = (await response.json()) as {
      ok?: boolean;
      events?: AuditEvent[];
      next_before?: OlderPosition | null;
    };
    if (signal.aborted) return null;
    if (payload.ok !== true) return { kind: 'failed' };
    return { kind: 'read', events: payload.events ?? [], next: payload.next_before ?? null };
  } catch {
    return signal.aborted ? null : { kind: 'failed' };
  }
}

function formatDetails(details: Record<string, unknown> | null): string {
  if (!details || Object.keys(details).length === 0) {
    return 'None recorded';
  }

  try {
    return JSON.stringify(details);
  } catch {
    return 'Not displayable';
  }
}

/** A store that counts the sign-outs and changes of role seen in this tab. */
function signInCounter() {
  let role = getRoleSessionSnapshot()?.role;
  let count = 0;
  return {
    read: () => count,
    subscribe: (notify: () => void) => {
      const check = () => {
        const now = getRoleSessionSnapshot()?.role;
        if (now === role) return;
        role = now;
        count += 1;
        notify();
      };
      const unsubscribe = subscribeRoleSession(check);
      // A change between the first render and this subscription counts too.
      check();
      return unsubscribe;
    },
  };
}

// The trail is mounted afresh for each sign-in, so its rows, its position, a
// read on its way and a typed filter (an id in it may be a child's) all go
// with the one before. A sign-in in another tab is not seen here; the route
// refuses the next older page instead.
function AuditTrailForSignIn() {
  const [counter] = useState(signInCounter);
  const signIn = useSyncExternalStore(counter.subscribe, counter.read, counter.read);
  return <AuditTrace key={signIn} />;
}

function AuditTrace() {
  // The page's own drawing in the new look: the paper tape out of the gym's old till. One page, two drawings: the reads,
  // the actions and the words are the same lines below. The tape is drawn only when there are lines to show, so a trail
  // that was not read never looks like one with nothing on it.
  const newLook = useRoomLook('auditTrail') === 'new';
  const hang = (old: string, till: string, paper = false) =>
    newLook ? { className: till, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
  /** A part of a line. On a narrow screen a line stands as a slip, and this keeps it a table's cell with its column's name. */
  const cell = (part: string, old: string | undefined, till = '') =>
    newLook ? { role: 'cell', 'data-part': part, className: `${s.cell} ${till}` } : { className: old };
  const as = (role: string, till: string) => (newLook ? { role, className: till } : {});
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [loadState, setLoadState] = useState<LoadState>('loading');
  const [reloadNonce, setReloadNonce] = useState(0);
  const [next, setNext] = useState<OlderPosition | null>(null);
  const [olderState, setOlderState] = useState<OlderState>('idle');
  // What is typed, and what the rows shown were read with.
  const [draft, setDraft] = useState<Filter>(NO_FILTER);
  const [filter, setFilter] = useState<Filter>(NO_FILTER);
  // The current first read. An older page belongs to it and is dropped with
  // it, so rows of one filter are never added under another's.
  const readRef = useRef<AbortController | null>(null);

  // The position last asked for. It stays set once answered, so a press that
  // lands before the new position renders cannot add the same page twice.
  const askedFrom = useRef<OlderPosition | null>(null);
  const trailEndRef = useRef<HTMLDivElement | null>(null);
  const firstFieldRef = useRef<HTMLInputElement | null>(null);

  const olderButtonRef = useRef<HTMLButtonElement | null>(null);
  const clearButtonRef = useRef<HTMLButtonElement | null>(null);
  const [focusReload, setFocusReload] = useState(false);

  // Every new first read starts here, in the press itself: from this moment
  // the rows, the position and the status of the read before are off the page.
  function readFromTheTop(wanted: Filter) {
    readRef.current?.abort();
    setLoadState('loading');
    setOlderState('idle');
    setNext(null);
    setFilter(wanted);
    setReloadNonce((value) => value + 1);
  }

  // The button pressed goes away with the message it is in; the always
  // mounted status region takes the focus and says what came back. After a
  // refusal the filter is not kept: it was typed under the sign-in refused.
  function reload(wanted: Filter) {
    readFromTheTop(wanted);
    trailEndRef.current?.focus();
  }

  useEffect(() => {
    const controller = new AbortController();
    readRef.current = controller;

    void (async () => {
      const page = await readPage(filter, null, controller.signal);
      if (!page) return;
      setEvents(page.kind === 'read' ? page.events : []);
      setNext(page.kind === 'read' ? page.next : null);
      setLoadState(page.kind === 'read' ? 'loaded' : page.kind);
    })();

    return () => controller.abort();
  }, [reloadNonce, filter]);

  async function showOlder() {
    const controller = readRef.current;
    if (!controller || controller.signal.aborted || !next || askedFrom.current === next) return;
    askedFrom.current = next;
    setOlderState('loading');
    const page = await readPage(filter, next, controller.signal);
    if (!page) return;
    // Focus follows the button that goes away, never someone who moved on.
    const focused = document.activeElement;
    const onButton = !focused || focused === document.body || focused === olderButtonRef.current;
    if (page.kind === 'dropped') {
      setEvents([]);
      setDraft(NO_FILTER);
      setFocusReload(onButton || focused === clearButtonRef.current);
      setLoadState('dropped');
      return;
    }
    if (page.kind !== 'read') {
      askedFrom.current = null;
      setOlderState('failed');
      return;
    }
    setEvents((shown) => [...shown, ...page.events]);
    setNext(page.next);
    setOlderState('idle');
    // Without a scroll: the rows just added are above it.
    if (!page.next && onButton) trailEndRef.current?.focus({ preventScroll: true });
  }

  function applyFilter(event: FormEvent) {
    event.preventDefault();
    readFromTheTop({ entity_type: draft.entity_type.trim(), entity_id: draft.entity_id.trim() });
  }

  function clearFilter() {
    setDraft(NO_FILTER);
    readFromTheTop(NO_FILTER);
    // The button goes away with the filter; keep the reader's place.
    firstFieldRef.current?.focus();
  }

  const filtered = filter.entity_type !== '' || filter.entity_id !== '';

  let trailStatus = next ? `${events.length} events shown.` : 'No older events to show.';
  if (events.length === 0) {
    trailStatus = filtered
      ? 'No audit events you can read match this filter.'
      : 'No audit events have been recorded for your organization yet.';
  }

  const stats = [
    { label: 'Current Stage', value: 'Audit Trace' },
    { label: 'Next Stage', value: 'None (last stage)' },
    { label: 'Events Shown', value: loadState === 'loaded' ? String(events.length) : '--' },
  ];

  const lines = (
    <table {...(newLook ? as('table', s.tape) : { className: 'ledger' })}>
      <caption {...hang('text-left', s.caption)}>Organization Audit Trail</caption>
      <thead {...as('rowgroup', s.heads)}>
        <tr {...as('row', '')}>
          <th scope="col" {...as('columnheader', `${s.head} ${s.when}`)}>Timestamp</th>
          <th scope="col" {...as('columnheader', s.head)}>Actor</th>
          <th scope="col" {...as('columnheader', `${s.head} ${s.role}`)}>Role</th>
          <th scope="col" {...as('columnheader', `${s.head} ${s.what}`)}>Event</th>
          <th scope="col" {...as('columnheader', `${s.head} ${s.on}`)}>Entity</th>
          <th scope="col" {...as('columnheader', `${s.head} ${s.details}`)}>Details</th>
        </tr>
      </thead>
      <tbody {...as('rowgroup', '')}>
        {events.map((event) => (
          <tr key={String(event.audit_id)} {...as('row', s.line)}>
            <td {...cell('Timestamp', 'whitespace-nowrap', s.when)}>{formatGymDateTimeShort(event.created_at) ?? event.created_at}</td>
            <td {...cell('Actor', undefined, s.exact)}>{event.actor_account_id ?? 'Not recorded'}</td>
            <td {...cell('Role', undefined)}>{event.actor_role ?? 'Not recorded'}</td>
            <td {...cell('Event', undefined)}>
              <span {...hang('ledger-val', s.event)}>{event.event_type}</span>
            </td>
            <td {...cell('Entity', undefined)}>
              {event.entity_type}
              <span {...hang('ledger-id block', `${s.under} ${s.exact}`)}>{event.entity_id}</span>
            </td>
            <td {...cell('Details', 'max-w-[34ch] break-words', `${s.exact} ${s.details}`)}>{formatDetails(event.details)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );

  const older = (
    <>
      {olderState === 'failed' && (
        <p className={newLook ? undefined : 't-typed mt-[var(--s3)] text-[length:var(--t-sm)]'} role="alert">
          Older events could not be read. The events above are unchanged. Try again.
        </p>
      )}
      {next && (
        <button
          ref={olderButtonRef}
          type="button"
          onClick={() => void showOlder()}
          aria-disabled={olderState === 'loading'}
          className={newLook ? 'btn' : 'btn mt-[var(--s3)] aria-disabled:cursor-not-allowed aria-disabled:opacity-60'}
        >
          {olderState === 'loading' ? 'Loading older events...' : 'Show older'}
        </button>
      )}
    </>
  );

  const keys = (
    <>
      <button type="submit" className="btn">
        Apply filter
      </button>
      {filtered && loadState !== 'dropped' && (
        <button ref={clearButtonRef} type="button" onClick={clearFilter} className="btn">
          Clear filter
        </button>
      )}
    </>
  );

  const status = (
    <section aria-label="Audit trace status" {...hang('flex flex-wrap gap-[var(--s3)]', s.glass)}>
      {stats.map((item) => (
        <span key={item.label} className="plaque">
          {item.label.toUpperCase()}: {item.value.toUpperCase()}
        </span>
      ))}
    </section>
  );

  const filterForm = (
    <form
      onSubmit={applyFilter}
      aria-label="Filter the audit trail"
      {...hang('mat-paper flex flex-wrap items-end gap-[var(--s3)] rounded-[var(--r-sm)] p-[var(--s4)]', s.front)}
    >
      <label {...hang('t-typed min-w-[16ch] flex-1 text-[length:var(--t-sm)]', s.field)}>
        Entity type (exact, for example session)
        <input
          ref={firstFieldRef}
          type="text"
          value={draft.entity_type}
          onChange={(event) => setDraft((value) => ({ ...value, entity_type: event.target.value }))}
          className={newLook ? 'input w-full' : 'input mt-[var(--s1)] w-full'}
        />
      </label>
      <label {...hang('t-typed min-w-[16ch] flex-1 text-[length:var(--t-sm)]', s.field)}>
        Entity ID (exact)
        <input
          type="text"
          value={draft.entity_id}
          onChange={(event) => setDraft((value) => ({ ...value, entity_id: event.target.value }))}
          className={newLook ? 'input w-full' : 'input mt-[var(--s1)] w-full'}
        />
      </label>
      {newLook ? <div className={s.keys}>{keys}</div> : keys}
    </form>
  );

  const out = (
    <>
      {/* .t-body pins a bone ink tuned for leather, and this line stands
          directly on the room's cork wall with no panel under it. The ink
          goes on a child span for the same cascade reason /evidence
          documents: ppbf.css is unlayered, so a utility on the .t-body
          element itself loses and never lands. */}
      {loadState === 'loading' && (
        <p {...hang('t-body', s.slip, true)} aria-busy="true">
          <span {...hang('text-[color:var(--hide-900)]', s.waits)}>Loading the audit trail...</span>
        </p>
      )}

      {/* A failed read and an empty trail must never look the same: one means
          nothing has happened, the other means we do not know what has. */}
      {loadState === 'failed' && (
        <div {...hang('mat-leather rounded-[var(--r-md)] border-2 border-[color:var(--restricted)] p-[var(--s5)]', s.failed, true)} role="alert">
          <span className="badge badge--restricted">
            <i>▲</i>Trail Not Read
          </span>
          <p className={newLook ? 't-body' : 't-body mt-[var(--s3)]'}>
            The audit trail could not be loaded, so this is not a record of nothing happening -- it is a record of
            nothing being read.
          </p>
          <button type="button" onClick={() => reload(filter)} className={newLook ? 'btn btn--ghost' : 'btn btn--ghost mt-[var(--s4)]'}>
            Retry loading the audit trail
          </button>
        </div>
      )}

      {loadState === 'refused' && (
        <div {...hang('mat-paper note-torn rounded-[var(--r-sm)] p-[var(--s5)]', s.slip, true)} role="alert">
          <p className={newLook ? undefined : 't-typed text-[length:var(--t-sm)]'}>
            Your role cannot read this entity type here, so nothing was read for it.
          </p>
        </div>
      )}

      {loadState === 'dropped' && (
        <div {...hang('mat-paper note-torn rounded-[var(--r-sm)] p-[var(--s5)]', s.slip, true)} role="alert">
          <p className={newLook ? undefined : 't-typed text-[length:var(--t-sm)]'}>
            Older events were refused under the current sign-in, so the events shown before were cleared.
          </p>
          <button type="button" onClick={() => reload(NO_FILTER)} autoFocus={focusReload} className={newLook ? 'btn' : 'btn mt-[var(--s4)]'}>
            Load the audit trail again
          </button>
        </div>
      )}

      {/* Law 4: every row is auditable, so the whole record speaks in the
          mono voice -- a ruled paper ledger, append-only, no row actions. */}
      {loadState === 'loaded' && events.length > 0 && (
        newLook ? (
          <section className={s.hangs}>
            <div className={s.paper} data-paper>
              {lines}
              <div className={s.foot}>{older}</div>
            </div>
            {/* The paper goes on into its roll while there are older lines to be had, and is torn off where there are none. */}
            <div className={next ? s.roll : s.torn} aria-hidden="true" />
          </section>
        ) : (
          <section className="mat-paper aged rounded-[var(--r-md)] p-[var(--s5)]">
            <div className="overflow-x-auto">
              {lines}
            </div>
            {older}
          </section>
        )
      )}

      {/* Always mounted, so what a read came back with is announced when it
          changes, an empty answer included. */}
      <div ref={trailEndRef} tabIndex={-1} role="status" className={newLook ? s.said : undefined}>
        {loadState === 'loaded' && (
          <p {...hang('mat-paper note-torn t-typed rounded-[var(--r-sm)] p-[var(--s4)] text-[length:var(--t-sm)]', s.slip, true)}>
            {trailStatus}
          </p>
        )}
      </div>
    </>
  );

  return (
    <main className="room room--file min-h-screen bg-[var(--hide-950)] text-[color:var(--bone-200)]">
      <header {...hang('mat-leather--raised border-b border-[color:rgb(var(--brass-400-rgb)_/_.22)] px-[var(--s5)] py-[var(--s5)]', s.masthead)}>
        <div {...hang('mx-auto flex w-full max-w-[1200px] flex-wrap items-end justify-between gap-[var(--s4)]', s.top)}>
          <div>
            <p className="t-eyebrow">Audit &amp; Change Trace</p>
            <h1 className="t-command mt-[var(--s2)]" style={newLook ? undefined : { fontSize: 'var(--t-xl)' }}>
              Audit Trace
            </h1>
            {/* The ledger has no 'why' field. pilot.audit_events records the
                event type, the actor, the entity and a details blob -- what
                happened and who did it. Its own building-map hint says exactly
                that; this line used to promise a reason nothing stores. */}
            <p className="t-body mt-[var(--s3)] max-w-[64ch]">
              The continuity ledger: what happened and who did it. No reason is recorded against an event, because
              nothing asks for one.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-[var(--s3)]">
            <ShadowChatButton context="Audit Trace" />
            <Link href="/simulator" className="btn btn--ghost">
              Validation Sandbox
            </Link>
          </div>
        </div>
      </header>

      <div {...hang('mx-auto w-full max-w-[1200px] space-y-[var(--s5)] p-[var(--s5)]', s.room)}>
        <DevelopmentPipelineBanner currentStage="audit" />

        {newLook ? (
          <div className={s.till}>
            <div className={s.crest}>{status}</div>
            {filterForm}
            <div className={s.lip} aria-hidden="true" />
            <div className={`${s.out} ${loadState === 'loaded' && events.length > 0 ? s.hung : ''}`}>{out}</div>
          </div>
        ) : (
          <>
            {status}

            {filterForm}

            {out}
          </>
        )}
      </div>
    </main>
  );
}

export default function AuditTracePage() {
  // Matches the gate on POST /api/pilot/audit/get, which admits the
  // organization admin and coach roles only. A wider gate here would render a
  // page whose only content is a 403.
  return (
    <RoleSessionGate allowedRoles={['admin', 'coach']}>
      <AuditTrailForSignIn />
    </RoleSessionGate>
  );
}
