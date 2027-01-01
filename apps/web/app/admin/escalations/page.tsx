"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import RoleSessionGate from '@/components/RoleSessionGate';
import ArmedButton from '@/components/ArmedButton';
import { apiBase } from '@/lib/apiBase';
import { formatGymDateTimeShort } from '@/src/lib/gymTime';
import { useDialogFocusTrap } from '@/src/lib/useDialogFocusTrap';
// Imported (type-only, erased at build time -- safe in a 'use client' page,
// matching e.g. app/athlete/sign-in/page.tsx's `import type { PilotRole }`)
// rather than re-declared here: escalationLadder.ts is the canonical source
// of truth for which source_types exist, and SOURCE_LABEL below is keyed off
// this same type so a future new source_type fails `npx tsc --noEmit` with a
// missing-key error instead of silently rendering a blank Source cell, which
// is exactly how 'incident'/'video_scan'/'compliance_violation' went blank
// here -- this file used to keep its own separate union that drifted out of
// sync with the real one.
import type { SafetyEscalationSourceType } from '@/src/server/pilot/escalationLadder';
import { PAIN_ESCALATION_LABEL, isPainReportEscalation } from '@/src/shared/painScoreLabel';
import AboveTheBars from '@/components/AboveTheBars';
import BackHome from '@/components/BackHome';
import RoleLink from '@/components/RoleLink';
import Link from 'next/link';
import { CLEARANCE_BOARD_PAGE, DECISION_LOOP_PAGE, handOffArrivalAthlete, isPlainClick } from '@/components/decisionLoopArrival';
import { useRoomLook } from '@/components/look/roomLook';
import s from './SafetyDesk.module.css';
import PainNoteReader, { painNoteEscalationTarget } from '@/components/PainNoteReader';

type EscalationSeverity = 'low' | 'moderate' | 'high' | 'critical';
type EscalationStatus = 'open' | 'acknowledged' | 'resolved';

interface SafetyEscalation {
  escalation_id: string;
  source_type: SafetyEscalationSourceType;
  athlete_id: string;
  severity: EscalationSeverity;
  reason: string;
  status: EscalationStatus;
  escalated_to_role: string;
  created_at: string;
  // Read only to tell an escalation filed from a pain report (#1528).
  metadata?: Record<string, unknown> | null;
  // Why it was closed, and when (9B-F7): the route already returns both to
  // this page's readers; a resolved row shows them.
  resolution_note?: string | null;
  resolved_at?: string | null;
}

// #1528: an escalation filed from a pain report reads "Pain report", not a
// severity word. The stored rung still sets the badge colour and the order.
const severityText = (item: SafetyEscalation) =>
  isPainReportEscalation(item.metadata) ? PAIN_ESCALATION_LABEL : item.severity;

// Critical shares --restricted with high (Jason, card OW25-48 A: "Medical-stop
// mark only for a medical stop"). --locked and its ✕ mean a medical stop
// (OD-2026-09-29-001), and no escalation source_type is one, so no row here
// wears it. The severity word in the badge tells critical from high.
const SEVERITY_BADGE: Record<EscalationSeverity, { rung: string; glyph: string }> = {
  critical: { rung: 'badge--restricted', glyph: '▲' },
  high: { rung: 'badge--restricted', glyph: '▲' },
  moderate: { rung: 'badge--monitor', glyph: '◉' },
  low: { rung: 'badge--monitor', glyph: '◉' },
};

// Record<SafetyEscalationSourceType, string> (not Record<string, string>) is
// load-bearing: TypeScript rejects this object if it is missing a key for
// any value the canonical union admits, so a new source_type added to
// escalationLadder.ts without a label here is a compile error, not a blank
// cell in production.
// Exported so page.test.tsx can assert, without a full render, that every
// value SAFETY_ESCALATION_SOURCE_TYPES admits has a non-blank label here.
export const SOURCE_LABEL: Record<SafetyEscalationSourceType, string> = {
  near_miss: 'Near Miss',
  pain_report: 'Pain Report',
  safety_gate_evaluation: 'Safety Gate',
  repeated_pattern: 'Repeated Pattern',
  athlete_voice: 'Athlete Voice',
  training_hold: 'Training Hold',
  incident: 'Incident',
  video_scan: 'Video Scan',
  compliance_violation: 'Compliance Violation',
  shadow_disclosure: 'SHADOW Disclosure',
  sparring_symptom: 'Sparring Symptoms',
};

const STATUS_TABS: Array<{ value: EscalationStatus | 'all'; label: string }> = [
  { value: 'open', label: 'Open' },
  { value: 'acknowledged', label: 'Acknowledged' },
  { value: 'resolved', label: 'Resolved' },
  { value: 'all', label: 'All' },
];

const TILE = 'border border-[color:var(--hide-700)] bg-[var(--hide-900)] px-[var(--s4)] py-[var(--s4)]';
const TILE_FIGURE = 'mt-[var(--s3)] text-[length:var(--t-xl)] font-black text-[color:var(--bone-100)]';

function formatDate(value: string): string {
  return formatGymDateTimeShort(value) ?? value;
}

/*
 * THE RESOLVE BOX STOPS WAITING AFTER 15 SECONDS (ADMINRECS-2, 36-F13). A
 * network that stalls without failing used to keep the box busy -- Cancel and
 * Escape are off while a close is sent -- until a reload. The close, and the
 * reads that follow it, now give up after this long. A close that runs out of
 * time is a lost reply: whether it was resolved is not known, and the server
 * may still be working on it.
 */
const RESOLVE_WAIT_MS = 15_000;

class NoAnswerInTime extends Error {}

/** One request and its JSON body (null if it would not parse), given up after `waitMs`. */
async function fetchJsonWithin(url: string, init: RequestInit, waitMs: number): Promise<{ response: Response; payload: unknown }> {
  const controller = new AbortController();
  const work = (async () => {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const payload: unknown = await response.json().catch(() => null);
    return { response, payload };
  })();
  // The losing side of the race below must not surface as an unhandled rejection.
  work.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new NoAnswerInTime());
    }, waitMs);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

type LoadOutcome = { outcome: 'filled'; escalations: SafetyEscalation[] } | { outcome: 'failed' } | { outcome: 'overtaken' };

type EscalationRecordRead = { kind: 'found'; item: SafetyEscalation } | { kind: 'absent' } | { kind: 'unreadable' };

const fitsTab = (status: EscalationStatus, tab: EscalationStatus | 'all') => tab === 'all' || status === tab;

export default function EscalationsPage() {
  // The new look is a drawing (SafetyDesk.module.css): the same parts in the same order, laid out another way.
  const desk = useRoomLook('safetyDesk') === 'new';
  const [role, setRole] = useState<string | null>(null);
  const [roleFetchFailed, setRoleFetchFailed] = useState(false);
  const [items, setItems] = useState<SafetyEscalation[] | null>(null);
  const [statusFilter, setStatusFilter] = useState<EscalationStatus | 'all'>('open');
  const [errorMessage, setErrorMessage] = useState('');
  // A re-read after a close failed and the list read before is still on screen
  // (ADMINRECS-2, 36-F14). Every figure counted from that list says so.
  const [listStale, setListStale] = useState(false);
  const itemsRef = useRef<SafetyEscalation[] | null>(null);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);
  // Athlete names for the Athlete column, from the roster this page's readers
  // already have (UXB-12): an escalation names a child, never an id.
  const [athleteNames, setAthleteNames] = useState<ReadonlyMap<string, string>>(new Map());
  // A failed name read is said once above the queue, with a way back, so rows
  // that all read "name not loaded" are not mistaken for one athlete (L8 review).
  const [namesState, setNamesState] = useState<'loading' | 'loaded' | 'failed'>('loading');
  const [namesAttempt, setNamesAttempt] = useState(0);
  const [actionMessage, setActionMessage] = useState('');
  // The escalation whose Acknowledge is being sent; every Acknowledge waits for it.
  const [ackBusyId, setAckBusyId] = useState<string | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  // The resolution note used to be collected in window.prompt(): a decision
  // about a minor, taken in unstyled browser chrome with no room, no material,
  // no glyph and no kiosk sizing, on the one screen in the building where the
  // record being written is why a red flag was closed. It is a dialog now --
  // the same role="dialog" aria-modal shape and the same focus trap
  // /admin/compliance-center already uses for Escalate, which is the LOWER
  // stakes flow of the two.
  const [resolving, setResolving] = useState<SafetyEscalation | null>(null);
  const [resolutionNote, setResolutionNote] = useState('');
  const [noteRefusal, setNoteRefusal] = useState('');
  // While a close is being sent the dialog stays open, with the reason, and
  // cannot be dismissed (ADMINRECS-1, 32B-F2): it closes only once the record
  // is known to be resolved.
  const [resolveBusy, setResolveBusy] = useState(false);
  const closeResolve = useCallback(() => {
    setResolving(null);
    setResolutionNote('');
    setNoteRefusal('');
  }, []);
  const resolveBusyRef = useRef(false);
  const dismissResolve = useCallback(() => {
    if (!resolveBusyRef.current) closeResolve();
  }, [closeResolve]);
  const resolveDialogRef = useDialogFocusTrap<HTMLDivElement>({
    open: resolving !== null,
    onClose: dismissResolve,
  });

  // The button that was pressed is switched off while the close is sent, so a refusal would leave the focus nowhere.
  useEffect(() => {
    if (noteRefusal) document.getElementById('resolution-note')?.focus();
  }, [noteRefusal]);

  const isAdmin = role === 'admin' || role === 'organization_admin';

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/athletes/list`, { credentials: 'include' });
        const payload = (await response.json().catch(() => ({}))) as { items?: Array<{ athlete_id?: unknown; full_name?: unknown }> };
        if (!live) return;
        if (!response.ok || !Array.isArray(payload.items)) {
          setNamesState('failed');
          return;
        }
        setNamesState('loaded');
        setAthleteNames(new Map(payload.items.flatMap((row) => (
          typeof row.athlete_id === 'string' && typeof row.full_name === 'string' && row.full_name.trim() !== ''
            ? [[row.athlete_id, row.full_name] as [string, string]]
            : []
        ))));
      } catch {
        // The column falls back to words; the queue itself is unaffected.
        if (live) setNamesState('failed');
      }
    })();
    return () => {
      live = false;
    };
  }, [namesAttempt]);

  const athleteCell = (athleteId: string): string => (
    athleteNames.get(athleteId) ?? (namesState === 'loading' ? '…' : 'Athlete (name not loaded)')
  );

  // 9B-F2: only the newest read may fill the list. Open -> All -> Open in
  // quick succession sent three reads; whichever answered last won, so the
  // Open tab could show every row. Each read takes a number, and an answer
  // that is not the newest is dropped.
  const loadSeq = useRef(0);
  // The tab on screen now, for a reload after an action: an Acknowledge,
  // Resolve or Scan that finishes after a tab switch reloads the tab the
  // reader is looking at, not the one that was open when they pressed it.
  const shownFilter = useRef<EscalationStatus | 'all'>(statusFilter);

  // keepOnFailure: a re-read after a refused or lost close. A failed re-read
  // then leaves the list already on screen as it was, rather than clearing it,
  // and marks it stale. With no list on screen (a tab still loading), it fails
  // as a first load does. waitMs: give up after that long (the reads that
  // follow a close). Says whether it filled the list, failed, or was overtaken
  // by a newer read -- an overtaken read touches nothing.
  const load = useCallback(async (
    status: EscalationStatus | 'all',
    options: { keepOnFailure?: boolean; waitMs?: number } = {},
  ): Promise<LoadOutcome> => {
    loadSeq.current += 1;
    const seq = loadSeq.current;
    const stale = () => seq !== loadSeq.current;
    try {
      const qs = status === 'all' ? '' : `?status=${status}`;
      const url = `${apiBase()}/api/pilot/escalations${qs}`;
      const init: RequestInit = { credentials: 'include' };
      let response: Response;
      let payload: { escalations?: SafetyEscalation[]; error?: string };
      if (options.waitMs === undefined) {
        response = await fetch(url, init);
        payload = (await response.json().catch(() => ({}))) as typeof payload;
      } else {
        const answer = await fetchJsonWithin(url, init, options.waitMs);
        response = answer.response;
        payload = (answer.payload ?? {}) as typeof payload;
      }
      if (stale()) return { outcome: 'overtaken' };
      // A 2xx whose body would not parse, or carries no list, is a read that
      // did not come back -- not an empty queue.
      if (!response.ok || !Array.isArray(payload.escalations)) {
        throw new Error(payload.error || 'Unable to load escalations.');
      }
      setItems(payload.escalations);
      setErrorMessage('');
      setListStale(false);
      return { outcome: 'filled', escalations: payload.escalations };
    } catch (error) {
      if (stale()) return { outcome: 'overtaken' };
      if (options.keepOnFailure && itemsRef.current !== null) {
        setListStale(true);
        return { outcome: 'failed' };
      }
      setItems([]);
      // Never empty: the tiles and the list read this string to tell a failed
      // read from an empty one.
      setErrorMessage(
        (error instanceof Error && !(error instanceof NoAnswerInTime) && error.message) || 'Unable to load escalations.',
      );
      return { outcome: 'failed' };
    }
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        // POST, matching app/schedule/page.tsx -- the session route exports
        // POST only, so a GET here 405s and would silently hide every admin
        // control on this page forever.
        const response = await fetch(`${apiBase()}/api/pilot/auth/session`, { method: 'POST', credentials: 'include' });
        const payload = (await response.json().catch(() => ({}))) as { role?: string };
        if (!response.ok || !payload.role) {
          setRole(null);
          setRoleFetchFailed(true);
          return;
        }
        setRole(payload.role);
        setRoleFetchFailed(false);
      } catch {
        setRole(null);
        setRoleFetchFailed(true);
      }
    })();
  }, []);

  useEffect(() => {
    shownFilter.current = statusFilter;
    void (async () => {
      await load(statusFilter);
    })();
  }, [load, statusFilter]);

  const counts = useMemo(() => {
    const source = items ?? [];
    // Pain-report escalations at the rungs Critical and High count are on
    // their own tile instead (#1528 Q3), the same set the header badge counts
    // apart; a moderate or low one stays in Total only, like any other.
    // Total still counts every row.
    const severe = source.filter((item) => item.severity === 'critical' || item.severity === 'high');
    const others = severe.filter((item) => !isPainReportEscalation(item.metadata));
    return {
      critical: others.filter((item) => item.severity === 'critical').length,
      high: others.filter((item) => item.severity === 'high').length,
      pain: severe.length - others.length,
      total: source.length,
    };
  }, [items]);

  async function handleAcknowledge(escalationId: string) {
    setAckBusyId(escalationId);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/escalations`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'acknowledge', escalation_id: escalationId }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(payload.error || 'Unable to acknowledge.');
      }
      setActionMessage('Escalation acknowledged.');
      await load(shownFilter.current);
    } catch (error) {
      setActionMessage(error instanceof Error ? error.message : 'Unable to acknowledge.');
    } finally {
      setAckBusyId(null);
    }
  }

  async function handleResolve(escalationId: string, note: string) {
    // A safety escalation about a minor does not close without a stated
    // reason. An empty confirm is treated as "not done deciding", not as
    // consent -- and, unlike a dismissed prompt, the dialog stays open with
    // the refusal beside the field it belongs to.
    if (note.trim() === '') {
      setNoteRefusal('A resolution needs a stated reason — the escalation was not resolved.');
      return;
    }
    resolveBusyRef.current = true;
    setResolveBusy(true);
    setNoteRefusal('');
    try {
      let response: Response | null = null;
      let payload: { ok?: boolean; error?: string } | null = null;
      try {
        const answer = await fetchJsonWithin(`${apiBase()}/api/pilot/escalations`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'resolve', escalation_id: escalationId, resolution_note: note }),
        }, RESOLVE_WAIT_MS);
        response = answer.response;
        payload = answer.payload as { ok?: boolean; error?: string } | null;
      } catch {
        // No answer reached this page, or none in time: handled below as a
        // lost reply.
      }
      if (response && payload !== null && response.ok && payload.ok) {
        closeResolve();
        setActionMessage('Escalation resolved.');
        await load(shownFilter.current, { waitMs: RESOLVE_WAIT_MS });
        return;
      }
      // Only a 4xx is a refusal. A 5xx falls through to the lost reply below:
      // after a server error, whether it was resolved is not known.
      if (response && payload !== null && !response.ok && response.status < 500) {
        // An answered refusal: the list is read again, and the record checked
        // first, since the server also refuses a close because the escalation
        // is ALREADY resolved (by an earlier press whose reply was lost, or by
        // another admin). Then the record is what is said. Otherwise the
        // dialog stays open with the reason and the server's own words.
        const refusedRead = await rereadShownTab(escalationId, await readEscalationStatus(escalationId));
        if (refusedRead.kind === 'found' && refusedRead.item.status === 'resolved') {
          closeResolve();
          setActionMessage('The record shows this escalation resolved.');
        } else {
          setNoteRefusal(`Not resolved: ${payload.error || 'the server refused it.'}`);
        }
        return;
      }
      // A LOST REPLY (no answer, none in time, a server error, or one that
      // could not be read): whether it was resolved is not known. Read the
      // record again and say what it shows, not that this press did it:
      // another admin may have.
      setNoteRefusal('Not known whether it was resolved. Reading it again…');
      const shown = await rereadShownTab(escalationId, await readEscalationStatus(escalationId));
      if (shown.kind === 'found' && shown.item.status === 'resolved') {
        closeResolve();
        setActionMessage('The record shows this escalation resolved.');
      } else if (shown.kind === 'unreadable') {
        setNoteRefusal('Still not known whether it was resolved: the record could not be read. Your reason is still here.');
      } else if (shown.kind === 'absent') {
        // The read worked but no longer lists it (a resolved escalation about
        // a deleted athlete leaves the list): that says nothing either way.
        setNoteRefusal('Still not known whether it was resolved: the list no longer shows this escalation. Your reason is still here.');
      } else {
        // The server may still be working on a close whose reply was lost (no
        // answer in time, a server error, a dropped connection), so an open
        // record now is not its answer. Pressing Resolve again is safe: a
        // refusal because it is already resolved reads the record.
        setNoteRefusal('The record does not show it resolved yet. Your reason is still here.');
      }
    } finally {
      resolveBusyRef.current = false;
      setResolveBusy(false);
    }
  }

  /*
   * THE TAB ON SCREEN, READ AGAIN AFTER A CLOSE (ADMINRECS-2, 36-F14). If that
   * read fails, the list read before stays, and the row of the escalation
   * whose record was just read is set from that record: the page never says
   * "resolved" beside a row that still reads open. A row that no longer fits
   * the tab leaves the list, and the counts, taken from the list, follow. Only
   * the newest read failing does this; a read overtaken by a newer one (a tab
   * switch) touches nothing.
   *
   * Returns the newest word on the escalation, which the dialog then says, so
   * it never contradicts the row: a record read that shows it resolved stands;
   * otherwise a re-read that filled the list and holds the row is newer than
   * the record read, and one that no longer holds a row the record put on
   * this tab means it moved since -- not known which way. A record read that
   * failed is answered by a re-read that holds the row.
   */
  async function rereadShownTab(escalationId: string, record: EscalationRecordRead): Promise<EscalationRecordRead> {
    const tab = shownFilter.current;
    const reread = await load(tab, { keepOnFailure: true, waitMs: RESOLVE_WAIT_MS });
    if (reread.outcome === 'failed' && record.kind === 'found' && shownFilter.current === tab) {
      const fresh = record.item;
      setItems((current) => current?.flatMap((row) => {
        if (row.escalation_id !== fresh.escalation_id) return [row];
        return fitsTab(fresh.status, tab) ? [fresh] : [];
      }) ?? current);
    }
    if (reread.outcome !== 'filled' || (record.kind === 'found' && record.item.status === 'resolved')) return record;
    const listed = reread.escalations.find((row) => row.escalation_id === escalationId);
    if (listed) return { kind: 'found', item: listed };
    if (record.kind === 'found' && fitsTab(record.item.status, tab)) return { kind: 'absent' };
    return record;
  }

  /** The escalation as the record shows it now: found, absent from a list that was read, or unreadable (no answer in time included). */
  async function readEscalationStatus(escalationId: string): Promise<EscalationRecordRead> {
    try {
      const { response, payload } = await fetchJsonWithin(
        `${apiBase()}/api/pilot/escalations`,
        { credentials: 'include' },
        RESOLVE_WAIT_MS,
      );
      const escalations = (payload as { escalations?: SafetyEscalation[] } | null)?.escalations;
      if (!response.ok || !Array.isArray(escalations)) return { kind: 'unreadable' };
      const found = escalations.find((item) => item.escalation_id === escalationId);
      return found ? { kind: 'found', item: found } : { kind: 'absent' };
    } catch {
      return { kind: 'unreadable' };
    }
  }

  async function handleScanPatterns() {
    setIsScanning(true);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/escalations`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'scan_patterns' }),
      });
      const payload = (await response.json().catch(() => ({}))) as { filed_count?: number; error?: string };
      if (!response.ok) {
        throw new Error(payload.error || 'Unable to scan for patterns.');
      }
      setActionMessage(
        payload.filed_count && payload.filed_count > 0
          ? `Scan complete: ${payload.filed_count} new repeated-pattern escalation(s) filed.`
          : 'Scan complete: no new patterns crossed the threshold.',
      );
      await load(shownFilter.current);
    } catch (error) {
      setActionMessage(error instanceof Error ? error.message : 'Unable to scan for patterns.');
    } finally {
      setIsScanning(false);
    }
  }

  const isLoading = items === null;
  // The failed load empties `items`, so every figure counted from it would
  // read 0. The tiles take the same test the list below already takes. A list
  // kept after a failed re-read is not current either, so they say that too.
  const listUnavailable = errorMessage !== '' || listStale;

  return (
    <RoleSessionGate allowedRoles={['admin', 'coach']}>
      <main className="room room--clinic min-h-screen">
        <div className={desk ? s.desk : 'mx-auto w-full max-w-6xl px-[var(--s5)] py-[var(--s6)] lg:px-[var(--s6)]'}>
          {/* Room DNA (clinic): the room's own cabinetry under the masthead, its
              green banker's shade, and the blackletter reserved for the clinic
              masthead at display size only. The eyebrow states --brass-200
              because --brass-400 is 3.34:1 on .mat-wood's lit edge; the full
              note, and where that restatement really belongs, is on
              /coach/sports-medicine. */}
          {/* Never nearer the edge than 73px: the shade is 89px and its pool of
              light 233px, centred, so 8% alone put the light past a phone's
              screen and widened the page (#1482 item 5). Unchanged above ~900px. */}
          {desk ? null : <i aria-hidden="true" className="lamp lamp--green right-[max(8%,73px)]" />}
          <header className={desk ? s.top : 'mat-wood rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]'}>
            <p className="t-eyebrow text-[color:var(--brass-200)]">Safety</p>
            <h1
              className="t-gothic mt-[var(--s3)] text-[color:var(--bone-100)]"
              style={{ fontSize: 'var(--t-2xl)' }}
            >
              Escalations
            </h1>
            <p className="t-body mt-[var(--s3)] max-w-4xl">
              No email says what happened -- a near miss, pain report, or safety-gate flag severe enough to
              escalate is read here, and only here. Staff who switch email alerts on get only &ldquo;open the
              app&rdquo;. Nothing auto-resolves; a human closes every row.
            </p>
            {/* Room DNA (clinic): both of these were --locked red, the colour
                this room reserves for a medical or safeguarding fact. One is a
                failed read of the queue; the other is a failed read of the
                caller's own role. --restricted carries them, each keeping the
                glyph and gaining the uppercase label Law 3 asks for -- colour
                was doing that work alone. */}
            {errorMessage ? (
              <div role="alert" className="alert alert--warning mt-[var(--s3)]">
                <span className="alert-icon" aria-hidden="true">▲</span>
                <div className="alert-body">
                  <p className="alert-title">Attention</p>
                  <p className="alert-msg">{errorMessage}</p>
                </div>
              </div>
            ) : null}
            {listStale && !errorMessage ? (
              <div role="alert" className="alert alert--warning mt-[var(--s3)]">
                <span className="alert-icon" aria-hidden="true">▲</span>
                <div className="alert-body">
                  <p className="alert-title">Attention</p>
                  <p className="alert-msg">
                    The list could not be read again. It shows what was read before, and may be out of date. Reload to retry.
                  </p>
                </div>
              </div>
            ) : null}
            {roleFetchFailed ? (
              <div role="alert" className="alert alert--warning mt-[var(--s3)]">
                <span className="alert-icon" aria-hidden="true">▲</span>
                <div className="alert-body">
                  <p className="alert-title">Attention</p>
                  <p className="alert-msg">
                    Your role could not be verified, so resolve and pattern-scan controls are hidden. Reload to retry.
                  </p>
                </div>
              </div>
            ) : null}
            {actionMessage ? <p className="t-body mt-[var(--s3)] font-semibold text-[color:var(--brass-300)]">{actionMessage}</p> : null}
          </header>

          <section className={desk ? s.tally : 'mt-[var(--s5)] grid gap-[var(--s4)] md:grid-cols-4'}>
            <article className={desk ? undefined : TILE}>
              <p className="t-eyebrow">Critical (this view)</p>
              <p className={desk ? undefined : TILE_FIGURE}>{isLoading ? '—' : listUnavailable ? 'Unavailable' : counts.critical}</p>
            </article>
            <article className={desk ? undefined : TILE}>
              <p className="t-eyebrow">High (this view)</p>
              <p className={desk ? undefined : TILE_FIGURE}>{isLoading ? '—' : listUnavailable ? 'Unavailable' : counts.high}</p>
            </article>
            <article className={desk ? undefined : TILE}>
              <p className="t-eyebrow">Pain reports (this view)</p>
              <p className={desk ? undefined : TILE_FIGURE}>{isLoading ? '—' : listUnavailable ? 'Unavailable' : counts.pain}</p>
            </article>
            <article className={desk ? undefined : TILE}>
              <p className="t-eyebrow">Total (this view)</p>
              <p className={desk ? undefined : TILE_FIGURE}>{isLoading ? '—' : listUnavailable ? 'Unavailable' : counts.total}</p>
            </article>
          </section>

          <div className={desk ? s.tabs : 'mt-[var(--s5)] flex flex-wrap items-center gap-[var(--s3)]'}>
            {STATUS_TABS.map((tab) => (
              <button
                key={tab.value}
                type="button"
                onClick={() => {
                  if (tab.value === statusFilter) return;
                  // 9B-F2: the last tab's rows do not stand in for this one while it loads.
                  setItems(null);
                  // A changed tab is a new read: the line about the last one goes.
                  setListStale(false);
                  setStatusFilter(tab.value);
                }}
                aria-current={desk && statusFilter === tab.value ? 'true' : undefined}
                className={desk ? s.tab : `btn ${statusFilter === tab.value ? '' : 'btn--ghost'}`}
              >
                {tab.label}
              </button>
            ))}
            {isAdmin ? (
              <button type="button" disabled={isScanning} onClick={() => void handleScanPatterns()} className="btn btn--ghost ml-auto disabled:opacity-50">
                {isScanning ? 'Scanning…' : 'Scan for repeated patterns'}
              </button>
            ) : null}
          </div>

          {isLoading ? (
            <div className="empty mt-[var(--s5)]">
              <div className="empty-glyph" aria-hidden="true">◌</div>
              <div className="empty-title">Loading escalations…</div>
            </div>
          ) : errorMessage ? (
            // A failed load must not wear the empty state's clothes: "Nothing
            // in this view" is a claim about the data, and after an error we
            // hold no data to make claims about.
            <div className="empty mt-[var(--s5)]">
              <div className="empty-glyph" aria-hidden="true">✕</div>
              <div className="empty-title">Escalations could not be loaded</div>
              <div className="empty-msg">The list above is unavailable, not empty. Reload to retry.</div>
            </div>
          ) : items.length === 0 && listStale ? (
            // Not "nothing in this view": the read that would say so failed.
            <div className="empty mt-[var(--s5)]">
              <div className="empty-glyph" aria-hidden="true">✕</div>
              <div className="empty-title">Escalations could not be read again</div>
              <div className="empty-msg">This view is not known to be empty. Reload to retry.</div>
            </div>
          ) : items.length === 0 ? (
            <div className="empty mt-[var(--s5)]">
              <div className="empty-glyph" aria-hidden="true">◌</div>
              <div className="empty-title">Nothing in this view</div>
              <div className="empty-msg">No {statusFilter === 'all' ? '' : statusFilter} escalations right now.</div>
            </div>
          ) : (
            <>
            {namesState === 'failed' ? (
              <div className="alert alert--warning mt-[var(--s5)]" role="status">
                <span className="alert-icon" aria-hidden="true">▲</span>
                <div className="alert-body">
                  <p className="alert-msg">Athlete names could not be loaded, so the Athlete column cannot tell these apart.</p>
                  <div className="alert-action">
                    <button
                      type="button"
                      onClick={() => {
                        setNamesState('loading');
                        setNamesAttempt((n) => n + 1);
                      }}
                      className="btn btn--ghost"
                    >
                      Check again
                    </button>
                  </div>
                </div>
              </div>
            ) : null}
            {/* In the new look the same table is a column of pinned sheets. Its roles are written out because a
                browser drops them from a table that is not laid out as one. */}
            <section className={desk ? undefined : 'mat-leather mt-[var(--s5)] overflow-x-auto rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)]'}>
              <table role="table" className={desk ? s.sheets : 'w-full text-left'}>
                <thead role="rowgroup">
                  <tr role="row" className="t-eyebrow border-b border-[color:var(--hide-700)]">
                    <th role="columnheader" className="px-[var(--s4)] py-[var(--s3)]">Severity</th>
                    <th role="columnheader" className="px-[var(--s4)] py-[var(--s3)]">Source</th>
                    <th role="columnheader" className="px-[var(--s4)] py-[var(--s3)]">Athlete</th>
                    <th role="columnheader" className="px-[var(--s4)] py-[var(--s3)]">Reason</th>
                    <th role="columnheader" className="px-[var(--s4)] py-[var(--s3)]">Filed</th>
                    <th role="columnheader" className="px-[var(--s4)] py-[var(--s3)]">Actions</th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {items.map((item) => {
                    const badge = SEVERITY_BADGE[item.severity];
                    return (
                      <tr key={item.escalation_id} role="row" data-paper={desk ? true : undefined} className="border-b border-[color:var(--hide-800)] last:border-b-0 align-top">
                        <td role="cell" data-what="Severity" className="px-[var(--s4)] py-[var(--s3)]">
                          <span className={`badge ${badge.rung}`}><i>{badge.glyph}</i>{severityText(item)}</span>
                        </td>
                        <td role="cell" data-what="Source" className="t-body px-[var(--s4)] py-[var(--s3)]">{SOURCE_LABEL[item.source_type]}</td>
                        <td role="cell" data-what="Athlete" className="t-body px-[var(--s4)] py-[var(--s3)]">
                          {athleteCell(item.athlete_id)}
                          {/* This athlete's records (app scrub CS-08), named by the
                              pages' own titles. Both pages admit exactly the
                              roles this one does (coach, admin). The athlete
                              goes in page memory, never the address (#1474 Q2 = C);
                              each page opens on them only if its roster lists them. */}
                          {/* One link per line: side by side, two underlined
                              uppercase labels read as one phrase. */}
                          <span className="mt-[var(--s2)] flex flex-col items-start gap-[var(--s4)] t-label">
                            <Link
                              href={CLEARANCE_BOARD_PAGE}
                              className="underline"
                              onClick={(event) => {
                                if (isPlainClick(event)) handOffArrivalAthlete(item.athlete_id, CLEARANCE_BOARD_PAGE);
                              }}
                            >
                              Clearance Board
                            </Link>
                            <Link
                              href={DECISION_LOOP_PAGE}
                              className="underline"
                              onClick={(event) => {
                                if (isPlainClick(event)) handOffArrivalAthlete(item.athlete_id, DECISION_LOOP_PAGE);
                              }}
                            >
                              SHADOW Decision Loop
                            </Link>
                          </span>
                        </td>
                        <td role="cell" data-what="Reason" className="t-body px-[var(--s4)] py-[var(--s3)] max-w-[40ch]">
                          {item.reason}
                          {/* DR-25 (Q12 A on #2139): a pain note's escalation opens its note here. */}
                          {(() => {
                            const nearMissId = painNoteEscalationTarget(item.metadata);
                            return nearMissId ? <PainNoteReader nearMissId={nearMissId} /> : null;
                          })()}
                        </td>
                        <td role="cell" data-what="Filed" className="t-body px-[var(--s4)] py-[var(--s3)]">{formatDate(item.created_at)}</td>
                        <td role="cell" data-what="Actions" className="px-[var(--s4)] py-[var(--s3)]">
                          {item.status === 'open' ? (
                            <div className="flex flex-col gap-[var(--s2)]">
                              {/* The armed second press, as on the coach home and the
                                  floor board (#1678, F-129; Jason's "Small fixes bundle",
                                  OWNER_DECISIONS:6629; #2131 QR6 = A), in its words. */}
                              <ArmedButton
                                className="btn--lever min-h-[44px] disabled:cursor-not-allowed disabled:opacity-60"
                                armKey={item.escalation_id}
                                disabled={ackBusyId !== null && ackBusyId !== item.escalation_id}
                                busy={ackBusyId === item.escalation_id}
                                busyLabel="Acknowledging..."
                                armedLabel={`Press again: acknowledge ${athleteCell(item.athlete_id)}`}
                                onConfirm={() => void handleAcknowledge(item.escalation_id)}
                              >
                                Acknowledge
                              </ArmedButton>
                              {isAdmin ? (
                                <button type="button" onClick={() => setResolving(item)} className="btn--lever min-h-[44px]">
                                  Resolve
                                </button>
                              ) : null}
                            </div>
                          ) : item.status === 'acknowledged' && isAdmin ? (
                            <button type="button" onClick={() => setResolving(item)} className="btn--lever min-h-[44px]">
                              Resolve
                            </button>
                          ) : item.status === 'resolved' ? (
                            <div className="flex flex-col items-start gap-[var(--s2)]">
                              <span className="badge badge--cleared"><i>✓</i>{item.status}</span>
                              {/* 9B-F7: the note the dialog asks for, shown where the row is. */}
                              {item.resolved_at ? (
                                <span className="t-label">Closed {formatDate(item.resolved_at)}</span>
                              ) : null}
                              {item.resolution_note && item.resolution_note.trim() !== '' ? (
                                <p className="t-body max-w-[32ch] whitespace-pre-wrap break-words">
                                  <span className="t-label">Why it was closed: </span>
                                  {item.resolution_note}
                                </p>
                              ) : (
                                <span className="t-label">No reason was recorded.</span>
                              )}
                            </div>
                          ) : (
                            <span className="badge badge--cleared"><i>✓</i>{item.status}</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>
            </>
          )}

          {/* The durable record of why a red flag about a child was closed.
              Deliberately unriveted: ppbf.css allows "one ceremonial rivet per
              screen at most", and a riveted card is Front Office DNA, not this
              room's. Cabinetry, a green-shaded reading light, kiosk-sized
              field and buttons instead. */}
          {resolving ? (
            <AboveTheBars>
            <div className="fixed inset-0 z-[70] flex overflow-y-auto bg-black/70 p-[var(--s4)]">
              <div
                ref={resolveDialogRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby="resolve-escalation-heading"
                className="m-auto mat-wood w-full max-w-lg rounded-[var(--r-lg)] border border-[color:var(--brass-700)] p-[var(--s5)]"
              >
                <p className="t-eyebrow text-[color:var(--brass-200)]">
                  {SOURCE_LABEL[resolving.source_type]} &middot; {severityText(resolving)}
                </p>
                <h2
                  id="resolve-escalation-heading"
                  className="t-command mt-[var(--s3)]"
                  style={{ fontSize: 'var(--t-lg)' }}
                >
                  Close this escalation
                </h2>
                <p className="t-body mt-[var(--s3)]">
                  This is the durable record of why the flag was closed. It stays with this escalation and
                  shows on it under Resolved and All, to admins and to the coaches who can see this escalation
                  (once resolved, an escalation about a deleted athlete leaves the list). Closing the escalation closes the workflow only — it clears nothing and lifts no
                  training hold.
                </p>
                <div className="field mt-[var(--s4)]">
                  <label className="t-label" htmlFor="resolution-note">Resolution note (required)</label>
                  <textarea
                    id="resolution-note"
                    className="textarea input--kiosk"
                    rows={3}
                    value={resolutionNote}
                    onChange={(event) => {
                      setResolutionNote(event.target.value);
                      setNoteRefusal('');
                    }}
                  />
                </div>
                {noteRefusal ? (
                  <div role="alert" className="alert alert--warning alert--tight">
                    <span className="alert-icon" aria-hidden="true">▲</span>
                    <div className="alert-body">
                      <p className="alert-title">Attention</p>
                      <p className="alert-msg">{noteRefusal}</p>
                    </div>
                  </div>
                ) : null}
                <div className="mt-[var(--s4)] flex flex-wrap gap-[var(--s3)]">
                  {/* Cancel first in the DOM: the way out is the first thing a
                      keyboard user reaches and the first thing a screen reader
                      announces after the warning. */}
                  <button type="button" onClick={closeResolve} disabled={resolveBusy} className="btn btn--ghost btn--kiosk flex-1">
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={resolveBusy}
                    onClick={() => void handleResolve(resolving.escalation_id, resolutionNote)}
                    className="btn btn--kiosk flex-1"
                  >
                    {resolveBusy ? 'Resolving…' : 'Resolve'}
                  </button>
                </div>
              </div>
            </div>
            </AboveTheBars>
          ) : null}

          <div className="mt-[var(--s6)] flex flex-wrap gap-[var(--s3)]">
            {/* Safety Flags admits coach and admin (its RoleSessionGate);
                one link to it from this queue (app scrub CS-08). */}
            <RoleLink href="/admin/safety-flags" roles={['coach', 'admin']} className="btn btn--ghost">
              Safety Flags
            </RoleLink>
            {/* Admits a coach as well as an admin: Compliance Center is
                admin-only, and back goes to the reader's own home (lane U2). */}
            <RoleLink href="/admin/compliance-center" roles={['admin']} className="btn btn--ghost">
              Compliance Center
            </RoleLink>
            {/* Safety Review is admin-only; this queue also admits a coach (lane AS-10, OFF-11). */}
            <RoleLink href="/admin/safety-review" roles={['admin']} className="btn btn--ghost">Safety Review</RoleLink>
            <BackHome />
          </div>
        </div>
      </main>
    </RoleSessionGate>
  );
}
