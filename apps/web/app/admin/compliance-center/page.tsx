'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import ShadowDataDeletionQueue from '@/components/ShadowDataDeletionQueue';
import { apiBase } from '@/lib/apiBase';
import { formatGymStamp } from '@/src/lib/gymTime';
import { useDialogFocusTrap } from '@/src/lib/useDialogFocusTrap';
import AboveTheBars from '@/components/AboveTheBars';
import BackHome from '@/components/BackHome';

interface ComplianceViolation {
  violation_id: string;
  rule_id: string;
  athlete_id: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
  status: 'new' | 'acknowledged' | 'escalated' | 'resolved' | 'dismissed';
  created_at: string;
  // Filled by the list read; null when the athlete or rule row is not on file,
  // and then the id is what there is to show.
  athlete_name?: string | null;
  rule_name?: string | null;
  // Where the record came from, as one fact. The stored details never reach
  // this page.
  filed_from_film_study?: boolean;
}

// The status tabs. 'all' is the whole register; every other tab asks the
// server for that status alone. Severity is asked of the server too, so a
// filter never searches only the rows already loaded.
const STATUS_TABS = ['all', 'new', 'acknowledged', 'escalated', 'resolved', 'dismissed'] as const;
const SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;

interface View {
  status: string;
  severity: string;
}

function violationsUrl(params: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== 'all') search.set(key, value);
  }
  const query = search.toString();
  return `${apiBase()}/api/pilot/compliance/violations${query ? `?${query}` : ''}`;
}

const inView = (v: ComplianceViolation, view: View) =>
  (view.status === 'all' || v.status === view.status) && (view.severity === 'all' || v.severity === view.severity);

// A request that has not answered in this long, headers and body together, is
// given up: a send as "not known", a read as failed. No dialog stays shut and
// no list read stays out for ever on a dead connection.
const REQUEST_TIMEOUT_MS = 30_000;

// body is undefined when it could not be read (not JSON, or it stalled).
async function request(url: string, init: RequestInit = {}): Promise<{ ok: boolean; status: number; body: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...init, credentials: 'include', signal: controller.signal });
    const body: unknown = await res.json().catch(() => undefined);
    return { ok: res.ok, status: res.status, body };
  } finally {
    clearTimeout(timer);
  }
}

type RegisterRead = { items: ComplianceViolation[]; limit?: unknown; next_before?: unknown };

// A read is good only with a 2xx and a readable list. Anything else fails:
// an unread register is never shown as an empty one.
async function readRegister(url: string): Promise<RegisterRead> {
  const res = await request(url);
  const body = res.body as { items?: unknown } | undefined;
  if (!res.ok || !body || !Array.isArray(body.items)) throw new Error('read failed');
  return body as RegisterRead;
}

// What a send's answer means. Only a 4xx is a refusal; a 5xx, a dropped
// connection or a timeout leaves it not known whether the change was made.
type SendOutcome = { kind: 'done' } | { kind: 'refused'; status: number; error: string } | { kind: 'unknown' };

async function send(url: string, method: string, body: unknown): Promise<SendOutcome> {
  try {
    const res = await request(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.ok) return { kind: 'done' };
    if (res.status >= 400 && res.status < 500) {
      return { kind: 'refused', status: res.status, error: (res.body as { error?: string } | undefined)?.error || '' };
    }
    return { kind: 'unknown' };
  } catch {
    return { kind: 'unknown' };
  }
}

// A refusal in words an admin can act on. The server's own sentence is kept
// when it has one; a bare "Not found" says what it means here.
function refusalWords(outcome: { status: number; error: string }): string {
  if (outcome.status === 404) return 'This violation could not be found, so nothing was recorded.';
  return outcome.error || 'The violation was not updated.';
}

type RowRead = { kind: 'row'; row: ComplianceViolation } | { kind: 'gone' } | { kind: 'failed' };

const athleteLabel = (v: ComplianceViolation) => v.athlete_name || v.athlete_id;
const ruleLabel = (v: ComplianceViolation) => v.rule_name || v.rule_id;

// Law 3: severity and workflow state each carry a glyph and an uppercase
// label on the badge ladder, never colour alone. Severity climbs three rungs:
// critical shares the restricted rung with high and is told apart by its word,
// since a compliance violation is not a medical stop (OW25-48 A; lane U1,
// SC2-3). Workflow state maps to what the queue still owes: new/escalated
// await action, acknowledged/dismissed are tracked, resolved is settled.
const SEVERITY_BADGE: Record<ComplianceViolation['severity'], { rung: string; glyph: string }> = {
  critical: { rung: 'badge--restricted', glyph: '▲' },
  high: { rung: 'badge--restricted', glyph: '▲' },
  medium: { rung: 'badge--monitor', glyph: '◉' },
  low: { rung: 'badge--cleared', glyph: '✓' },
};

// Room DNA (clinic): --locked, the red rung, means a medical stop and nothing
// else (OW25-48 A), so nothing on this page wears it. `escalated` is
// neither -- it is a workflow state meaning a human handed the row up the
// ladder, and it wore the same red as `critical` severity two badges to its
// left. It drops to --restricted, which is where the comment above already
// files it ("new/escalated await action"), and takes the ◈ RefusalStamp gives
// GET_PERMISSION -- "a request handed to someone else, not yet resolved" is
// exactly what escalated means, and the distinct glyph is what keeps it apart
// from `new` now that they share a rung. Law 3 was never colour's job alone.
const STATUS_BADGE: Record<ComplianceViolation['status'], { rung: string; glyph: string }> = {
  new: { rung: 'badge--restricted', glyph: '▲' },
  acknowledged: { rung: 'badge--monitor', glyph: '◉' },
  escalated: { rung: 'badge--restricted', glyph: '◈' },
  resolved: { rung: 'badge--cleared', glyph: '✓' },
  dismissed: { rung: 'badge--monitor', glyph: '◉' },
};

export default function AdminComplianceCenterPage() {
  const [violations, setViolations] = useState<ComplianceViolation[]>([]);
  const [errorMessage, setErrorMessage] = useState('');
  // What became of an acknowledge, said on its own card: with older pages
  // loaded the row can be far below the header, which is only for the list.
  const [rowMessages, setRowMessages] = useState<Map<string, string>>(new Map());
  const [isLoading, setIsLoading] = useState(true);
  const [dataAuthoritative, setDataAuthoritative] = useState(false);
  // The page size the server applied, and where the next older page starts
  // (null: no older row in this view). Both come from the server; the page
  // never builds a position from a date it received.
  const [readLimit, setReadLimit] = useState<number | null>(null);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [olderLoading, setOlderLoading] = useState(false);
  const [olderFailed, setOlderFailed] = useState(false);
  const olderLoadingRef = useRef(false);
  const olderButtonRef = useRef<HTMLButtonElement | null>(null);
  // Rows whose re-read after an action did not answer: each keeps its own
  // line, and the figures say they may be out of date.
  const [unreadRows, setUnreadRows] = useState<Set<string>>(new Set());
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [severityFilter, setSeverityFilter] = useState<string>('all');

  // The view the admin is looking at now, readable from an answer to a read
  // sent before they changed it.
  const viewRef = useRef<View>({ status: 'all', severity: 'all' });
  // Every fresh read of the list takes the next number; a list answer (fresh
  // or "Show older") whose number is no longer the latest is dropped, so an
  // old view's rows never land on a new one.
  const listGenRef = useRef(0);
  // List reads still out, and rows acted on while one was: such a read may
  // carry the row as it was before the action, so the row is read again once
  // every list read has landed.
  const listReadsOutRef = useRef(0);
  const rowsToRereadRef = useRef<Set<string>>(new Set());
  // Row reads are numbered per row: an older answer never replaces a newer one.
  const rowReadSeqRef = useRef<Map<string, number>>(new Map());
  // Focus after the list changes shape (a row left, or "Show older" went away).
  const pendingFocusRef = useRef<string | null>(null);
  // The row last replaced by a re-read: if the button that had focus went
  // with the old row (Escalate after escalating), focus goes to the row card.
  const settledRowRef = useRef<string | null>(null);
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const listHeadingRef = useRef<HTMLHeadingElement | null>(null);

  const [selectedViolation, setSelectedViolation] = useState<ComplianceViolation | null>(null);
  const [escalateToRole, setEscalateToRole] = useState('organization_admin');
  const [escalateSending, setEscalateSending] = useState(false);
  const [escalateMessage, setEscalateMessage] = useState('');
  // While a send is out, Cancel and Escape do nothing: the dialog holds what
  // was typed until the server has answered or the send has timed out.
  const sendingRef = useRef(false);
  // Each opening, closing and send of a dialog takes the next number; words
  // from an answer are written only while its number is the current one, so
  // one violation's answer never shows in another's dialog.
  const dialogTurnRef = useRef(0);
  const closeEscalateDialog = useCallback(() => {
    if (sendingRef.current) return;
    dialogTurnRef.current += 1;
    setSelectedViolation(null);
    setEscalateToRole('organization_admin');
    setEscalateMessage('');
  }, []);
  const escalateModalRef = useDialogFocusTrap<HTMLDivElement>({
    open: selectedViolation !== null,
    onClose: closeEscalateDialog,
  });
  // Resolving or dismissing a violation on a child's record is a durable
  // decision with a required reason, collected in the room's own dialog.
  const [closing, setClosing] = useState<{ violation: ComplianceViolation; action: 'resolve' | 'dismiss' } | null>(null);
  const [closingNote, setClosingNote] = useState('');
  const [noteRefusal, setNoteRefusal] = useState('');
  const [closeSending, setCloseSending] = useState(false);
  const closeClosingDialog = useCallback(() => {
    if (sendingRef.current) return;
    dialogTurnRef.current += 1;
    setClosing(null);
    setClosingNote('');
    setNoteRefusal('');
  }, []);
  const closeDialogRef = useDialogFocusTrap<HTMLDivElement>({
    open: closing !== null,
    onClose: closeClosingDialog,
  });
  // Per-row, not a single scalar: a transition in flight on one violation
  // must never disable another row's buttons.
  const [transitioningIds, setTransitioningIds] = useState<Set<string>>(new Set());
  // The same, read by the handlers: two quick presses send once.
  const transitioningRef = useRef<Set<string>>(new Set());
  // Counted from the rows on screen, never held beside them.
  const metrics = useMemo(
    () => ({
      total: violations.length,
      critical: violations.filter((v) => v.severity === 'critical').length,
      high: violations.filter((v) => v.severity === 'high').length,
      medium: violations.filter((v) => v.severity === 'medium').length,
      low: violations.filter((v) => v.severity === 'low').length,
    }),
    [violations],
  );

  const markUnread = useCallback((id: string, unread: boolean) => {
    setUnreadRows((prev) => {
      if (prev.has(id) === unread) return prev;
      const next = new Set(prev);
      if (unread) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  // A row leaving the list moves focus to the row after it, or to the
  // list's heading when it was the last.
  // Only when focus was on that row or in a dialog opened from it; focus
  // elsewhere on the page is left where it is.
  const removeRow = useCallback((id: string) => {
    const active = document.activeElement;
    const focusOnRow = !active || active === document.body
      || Boolean(rowRefs.current.get(id)?.contains(active) || active.closest('[role="dialog"]'));
    setViolations((rows) => {
      const index = rows.findIndex((row) => row.violation_id === id);
      if (index === -1) return rows;
      if (focusOnRow) pendingFocusRef.current = rows[index + 1]?.violation_id ?? '';
      return rows.filter((row) => row.violation_id !== id);
    });
  }, []);

  // Read one row again, through the same organization, deletion and athlete
  // scope as the list. Applied to the list only if no newer read of the same
  // row was sent since; a row that matches the view but is not in the list is
  // not added, and nothing is applied to a list that was read afresh since it
  // was sent. The outcome is returned either way, for the dialog to state.
  const rereadRow = useCallback(async (id: string): Promise<RowRead> => {
    const seq = (rowReadSeqRef.current.get(id) ?? 0) + 1;
    rowReadSeqRef.current.set(id, seq);
    const generation = listGenRef.current;
    let outcome: RowRead;
    try {
      const { items } = await readRegister(violationsUrl({ violation_id: id }));
      const row = items.find((item) => item.violation_id === id);
      outcome = row ? { kind: 'row', row } : { kind: 'gone' };
    } catch {
      outcome = { kind: 'failed' };
    }
    if (rowReadSeqRef.current.get(id) !== seq || listGenRef.current !== generation) return outcome;
    if (outcome.kind === 'failed') {
      markUnread(id, true);
      return outcome;
    }
    markUnread(id, false);
    if (outcome.kind === 'row' && inView(outcome.row, viewRef.current)) {
      const fresh = outcome.row;
      settledRowRef.current = id;
      setViolations((rows) => rows.map((row) => (row.violation_id === id ? fresh : row)));
    } else {
      removeRow(id);
    }
    return outcome;
  }, [markUnread, removeRow]);

  // After an action has answered: read the row now, and again once every
  // list read that was out has landed, since that read may carry the row as
  // it was before the action.
  const settleRow = useCallback((id: string): Promise<RowRead> => {
    if (listReadsOutRef.current > 0) rowsToRereadRef.current.add(id);
    return rereadRow(id);
  }, [rereadRow]);

  const listReadLanded = useCallback(() => {
    listReadsOutRef.current -= 1;
    if (listReadsOutRef.current > 0) return;
    const ids = [...rowsToRereadRef.current];
    rowsToRereadRef.current.clear();
    for (const id of ids) void rereadRow(id);
  }, [rereadRow]);

  const readView = useCallback(async (view: View) => {
    listGenRef.current += 1;
    const generation = listGenRef.current;
    listReadsOutRef.current += 1;
    olderLoadingRef.current = false;
    setIsLoading(true);
    setOlderLoading(false);
    try {
      const data = await readRegister(violationsUrl({ status: view.status, severity: view.severity }));
      if (generation === listGenRef.current) {
        setViolations(data.items);
        setReadLimit(typeof data.limit === 'number' ? data.limit : null);
        setNextBefore(typeof data.next_before === 'string' ? data.next_before : null);
        setDataAuthoritative(true);
        setOlderFailed(false);
        setUnreadRows(new Set());
        setRowMessages(new Map());
        setErrorMessage('');
        setIsLoading(false);
      }
    } catch {
      if (generation === listGenRef.current) {
        setDataAuthoritative(false);
        setViolations([]);
        setReadLimit(null);
        setNextBefore(null);
        setErrorMessage('Unable to load compliance violations');
        setIsLoading(false);
      }
    }
    listReadLanded();
  }, [listReadLanded]);

  useEffect(() => {
    void (async () => {
      await readView({ status: statusFilter, severity: severityFilter });
    })();
  }, [statusFilter, severityFilter, readView]);

  const changeView = (next: View) => {
    viewRef.current = next;
    setStatusFilter(next.status);
    setSeverityFilter(next.severity);
  };

  // "Show older": the next page after the server's own position, appended.
  // A row already shown is not shown twice.
  const readOlder = async () => {
    if (!nextBefore || olderLoadingRef.current) return;
    const generation = listGenRef.current;
    const view = viewRef.current;
    listReadsOutRef.current += 1;
    olderLoadingRef.current = true;
    setOlderLoading(true);
    setOlderFailed(false);
    try {
      const data = await readRegister(violationsUrl({ status: view.status, severity: view.severity, before: nextBefore }));
      if (generation === listGenRef.current) {
        const more = data.items;
        const following = typeof data.next_before === 'string' ? data.next_before : null;
        setViolations((rows) => {
          const shown = new Set(rows.map((row) => row.violation_id));
          const added = more.filter((row) => !shown.has(row.violation_id));
          // "Show older" goes away: focus to the first row it added, or to
          // the heading; only if focus was on the button or nowhere.
          const active = document.activeElement;
          const focusFree = !active || active === document.body || active === olderButtonRef.current;
          if (!following && focusFree) pendingFocusRef.current = added[0]?.violation_id ?? '';
          return [...rows, ...added];
        });
        setNextBefore(following);
        setOlderLoading(false);
      }
    } catch {
      if (generation === listGenRef.current) {
        setOlderFailed(true);
        setOlderLoading(false);
      }
    }
    if (generation === listGenRef.current) olderLoadingRef.current = false;
    listReadLanded();
  };

  // Applied once no dialog is open: a dialog keeps focus while it is up, and
  // when it closes this runs after the dialog has handed focus back to a
  // button that may no longer be on the page.
  const dialogOpen = closing !== null || selectedViolation !== null;
  useEffect(() => {
    if (dialogOpen) return;
    const settled = settledRowRef.current;
    settledRowRef.current = null;
    if (settled && pendingFocusRef.current === null) {
      const active = document.activeElement;
      if (!active || active === document.body) rowRefs.current.get(settled)?.focus({ preventScroll: true });
      return;
    }
    const target = pendingFocusRef.current;
    if (target === null) return;
    pendingFocusRef.current = null;
    const element = target ? rowRefs.current.get(target) : null;
    (element ?? listHeadingRef.current)?.focus({ preventScroll: true });
  }, [violations, dialogOpen]);

  // What the record says, after an answer that was a refusal or not known.
  // Never that the admin's own reason was saved: another admin may have
  // closed it.
  const recordSays = (read: RowRead, before: ComplianceViolation['status'], offerRetry: boolean): string => {
    // A reload would throw away what was typed; the server refuses a second
    // close or escalate, so trying again is safe.
    if (read.kind === 'failed') return 'The record could not be read again. Trying again is safe.';
    if (read.kind === 'gone') return 'It is no longer on this list.';
    if (read.row.status !== before) return `The record now says ${read.row.status}.`;
    return `The record still says ${read.row.status}.${offerRetry ? ' You can try again.' : ''}`;
  };

  const setRowMessage = (id: string, words: string) =>
    setRowMessages((prev) => {
      if ((prev.get(id) ?? '') === words) return prev;
      const next = new Map(prev);
      if (words) next.set(id, words);
      else next.delete(id);
      return next;
    });

  const markTransitioning = (id: string, on: boolean) => {
    if (on) transitioningRef.current.add(id);
    else transitioningRef.current.delete(id);
    setTransitioningIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const openDialog = (open: () => void) => {
    dialogTurnRef.current += 1;
    open();
  };

  const handleEscalate = async () => {
    if (!selectedViolation || sendingRef.current) return;
    const violation = selectedViolation;
    const turn = ++dialogTurnRef.current;
    const sayInDialog = (words: string) => {
      if (dialogTurnRef.current === turn) setEscalateMessage(words);
    };
    sendingRef.current = true;
    setEscalateSending(true);
    setEscalateMessage('');
    markTransitioning(violation.violation_id, true);
    const outcome = await send(`${apiBase()}/api/pilot/compliance/escalate`, 'POST', {
      violation_id: violation.violation_id,
      escalated_to_role: escalateToRole,
    });
    if (outcome.kind === 'done') {
      sendingRef.current = false;
      setEscalateSending(false);
      markTransitioning(violation.violation_id, false);
      closeEscalateDialog();
      void settleRow(violation.violation_id);
      return;
    }
    sendingRef.current = false;
    setEscalateSending(false);
    // A refusal is said in plain words, never as the server's own text.
    sayInDialog(outcome.kind === 'refused'
      ? 'It cannot be escalated now. The violation is being read again.'
      : 'It is not known whether this was escalated. The violation is being read again.');
    const read = await settleRow(violation.violation_id);
    sayInDialog(outcome.kind === 'refused'
      ? `It cannot be escalated now. ${recordSays(read, violation.status, false)}`
      : `It is not known whether this was escalated. ${recordSays(read, violation.status, true)}`);
    markTransitioning(violation.violation_id, false);
  };

  // The lifecycle levers: acknowledge is receipt; resolve and dismiss close
  // the workflow (never the underlying concern) and require a stated reason.
  // The server's compare-and-set is the authority. A close keeps its dialog,
  // and what was typed, until the server has answered.
  const transitionViolation = async (
    violation: ComplianceViolation,
    action: 'acknowledge' | 'resolve' | 'dismiss',
    reason = '',
  ) => {
    const isClosure = action !== 'acknowledge';
    if (!isClosure && transitioningRef.current.has(violation.violation_id)) return;
    const note = reason.trim();
    if (isClosure) {
      if (!note) {
        setNoteRefusal(`A ${action === 'resolve' ? 'resolution' : 'dismissal'} needs a stated reason — nothing was recorded.`);
        return;
      }
      if (sendingRef.current) return;
      dialogTurnRef.current += 1;
      sendingRef.current = true;
      setCloseSending(true);
      setNoteRefusal('');
    }

    markTransitioning(violation.violation_id, true);
    const outcome = await send(`${apiBase()}/api/pilot/compliance/violations`, 'PATCH', {
      violation_id: violation.violation_id,
      action,
      note: note || undefined,
    });

    if (outcome.kind === 'done') {
      if (isClosure) {
        sendingRef.current = false;
        setCloseSending(false);
        closeClosingDialog();
      } else {
        setRowMessage(violation.violation_id, '');
      }
      markTransitioning(violation.violation_id, false);
      void settleRow(violation.violation_id);
      return;
    }

    if (isClosure) {
      sendingRef.current = false;
      setCloseSending(false);
    }
    const said = outcome.kind === 'refused'
      ? refusalWords(outcome)
      : 'It is not known whether this was recorded.';
    const turn = dialogTurnRef.current;
    const show = isClosure
      ? (words: string) => { if (dialogTurnRef.current === turn) setNoteRefusal(words); }
      : (words: string) => setRowMessage(violation.violation_id, words);
    show(`${said} The violation is being read again.`);
    const read = await settleRow(violation.violation_id);
    show(outcome.kind === 'refused' ? said : `${said} ${recordSays(read, violation.status, true)}`);
    markTransitioning(violation.violation_id, false);
  };

  const severityPicked = severityFilter !== 'all';

  const metricValue = (value: number) => {
    if (isLoading) return '...';
    if (!dataAuthoritative) return '--';
    return String(value);
  };
  const countShown = metricValue;

  return (
    <RoleStandaloneView
      roleLabel="Admin Workspace"
      routeLabel="/admin/compliance-center"
      allowedRoles={['admin']}
      showShellHeader={false}
      room="clinic"
    >
      <div className="space-y-[var(--s5)]">
        {/* Room DNA (clinic): cabinetry, the green banker's shade, and the
            blackletter reserved for the clinic masthead at display size only.
            The eyebrow states --brass-200 because --brass-400 is 3.34:1 on
            .mat-wood's lit edge; the full note is on /coach/sports-medicine. */}
        <header className="mat-wood rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]">
          {/* Never nearer the edge than 73px: the shade is 89px and its pool of
              light 233px, centred, so 8% alone put the light past a phone's
              screen and widened the page (#1482 item 5). Unchanged above ~900px. */}
          <i aria-hidden="true" className="lamp lamp--green right-[max(8%,73px)]" />
          <p className="t-eyebrow text-[color:var(--brass-200)]">Compliance Management</p>
          <h1
            className="t-gothic mt-[var(--s3)] text-[color:var(--bone-100)]"
            style={{ fontSize: 'var(--t-2xl)' }}
          >
            Compliance Center
          </h1>
          <p className="t-body mt-[var(--s3)]">Review, manage, and escalate athlete compliance violations.</p>
          {/* --locked is a medical stop and nothing else (OW25-48 A). A register
              that would not load, and a transition the server bounced, are
              neither -- and the correct answer was already twelve lines below,
              in the .alert--warning the unavailable-metrics notice uses for
              exactly this. Same rung now, glyph and uppercase label intact. */}
          {errorMessage ? (
            <div role="alert" className="alert alert--warning">
              <span className="alert-icon" aria-hidden="true">▲</span>
              <div className="alert-body">
                <p className="alert-title">Attention</p>
                <p className="alert-msg">{errorMessage}</p>
              </div>
            </div>
          ) : null}
          {!errorMessage && !isLoading && !dataAuthoritative ? (
            <div role="alert" className="alert alert--warning">
              <span className="alert-icon" aria-hidden="true">▲</span>
              <div className="alert-body">
                <p className="alert-title">Attention</p>
                <p className="alert-msg">Compliance metrics are unavailable and intentionally not shown as zero.</p>
              </div>
            </div>
          ) : null}
        </header>

        {/* Metrics Dashboard.

            Every tile here is an aggregate over the rows shown, which are
            the pages read so far of this view, newest first. A bare
            "Critical" reads as "this gym has no critical violations" when a
            critical row simply was not read, so the labels say "(this view)"
            and the window is stated underneath. With a severity picked, the
            other three tiles say "Not in this view" rather than 0: a list
            that asked for Low says nothing about Critical. */}
        <section className="grid grid-cols-2 gap-[var(--s4)] sm:grid-cols-5">
          {([
            ['Total (this view)', metrics.total, null, null],
            ['Critical (this view)', metrics.critical, '▲', 'critical'],
            ['High (this view)', metrics.high, '▲', 'high'],
            ['Medium (this view)', metrics.medium, '◉', 'medium'],
            ['Low (this view)', metrics.low, '✓', 'low'],
          ] as [string, number, string | null, string | null][]).map(([label, value, glyph, severity]) => (
            <article key={label} className="border border-[color:var(--hide-700)] bg-[var(--hide-900)] p-[var(--s4)] text-center">
              <p className="t-eyebrow">{glyph ? `${glyph} ` : ''}{label}</p>
              {severity && severityPicked && severity !== severityFilter ? (
                <p className="t-muted mt-[var(--s2)]">Not in this view</p>
              ) : (
                <p className="mt-[var(--s2)] text-[length:var(--t-lg)] font-black text-[color:var(--bone-100)]">{metricValue(value)}</p>
              )}
            </article>
          ))}
        </section>

        {/* The window the figures above were computed over. Stated only when
            there is a read to describe -- a caveat over an unread register
            would be furniture explaining nothing. */}
        {!isLoading && dataAuthoritative && readLimit !== null && (violations.length > 0 || nextBefore) ? (
          <p className="t-muted">
            These figures cover the {violations.length} violation{violations.length === 1 ? '' : 's'} shown
            {statusFilter === 'all' ? '' : `, status ${statusFilter}`}{severityPicked ? `, severity ${severityFilter}` : ''},
            newest first — not this gym&rsquo;s whole compliance record.{' '}
            {nextBefore
              ? `Older ones are on file: Show older reads the next ${readLimit}.`
              : 'There are no older ones in this view.'}
            {olderFailed ? ' The next older page could not be read.' : ''}
            {unreadRows.size > 0
              ? ' A row could not be read again after a change, so these figures may be out of date.'
              : ''}
          </p>
        ) : null}

        <section className="mat-leather flex flex-wrap items-center gap-[var(--s4)] rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s4)]">
          <div className="flex flex-wrap gap-[var(--s3)]" role="group" aria-label="Filter violations by status">
            {STATUS_TABS.map((status) => (
              <button
                key={status}
                onClick={() => changeView({ status, severity: severityFilter })}
                aria-pressed={statusFilter === status}
                className={`inline-flex min-h-[44px] items-center rounded-[var(--r-sm)] border px-[var(--s4)] font-mono text-[length:var(--t-xs)] font-bold uppercase tracking-[0.08em] transition ${
                  statusFilter === status
                    ? 'border-[color:var(--brass-300)] bg-[var(--hide-800)] text-[color:var(--brass-300)]'
                    : 'border-[color:var(--hide-600)] bg-[var(--hide-950)] text-[color:var(--bone-300)] hover:border-[color:var(--brass-700)]'
                }`}
              >
                {status}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-[var(--s4)]">
            <label htmlFor="severity-filter" className="t-label">Severity:</label>
            <select id="severity-filter"
              value={severityFilter}
              onChange={(e) => changeView({ status: statusFilter, severity: e.target.value })}
              className="select w-auto"
            >
              <option value="all">All</option>
              {SEVERITIES.map((severity) => (
                <option key={severity} value={severity}>{severity[0].toUpperCase() + severity.slice(1)}</option>
              ))}
            </select>
          </div>
          {/* The rows shown, which are every page read so far of this view;
              the window line above says whether older ones are on file. */}
          <div className="t-muted ml-auto">
            Showing {countShown(violations.length)}
          </div>
        </section>

        {/* Violations List */}
        <section>
          <h2
            ref={listHeadingRef}
            tabIndex={-1}
            className="t-command mb-[var(--s4)]"
            style={{ fontSize: 'var(--t-lg)' }}
          >
            Violations ({countShown(violations.length)} shown)
          </h2>
          <div className="space-y-[var(--s4)]">
            {/* A register that failed to load is not a register the filters
                emptied. Pointing the admin at the Status and Severity
                selects for a read that never happened sends them to widen
                filters that were never the reason they see nothing -- and
                leaves them believing the gym has no matching violations. */}
            {isLoading ? (
              <div className="empty mat-leather rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)]">
                <p className="empty-msg mx-auto">Loading…</p>
              </div>
            ) : !dataAuthoritative ? (
              <div className="empty mat-leather rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)]">
                <p className="empty-msg mx-auto">
                  The violations register could not be loaded. This list is unavailable, not empty — violations
                  may be on file that are not shown here. Reload to retry.
                </p>
              </div>
            ) : violations.length === 0 ? (
              <div className="empty mat-leather rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)]">
                <p className="empty-msg mx-auto">
                  {nextBefore
                    ? 'None of the rows read so far are in this view any more. Older ones are on file: Show older reads them.'
                    : 'No violations match the current filters. Try setting Status to "all" and Severity to "all".'}
                </p>
              </div>
            ) : (
              violations.map((v) => (
                <div
                  key={v.violation_id}
                  ref={(element) => {
                    if (element) rowRefs.current.set(v.violation_id, element);
                    else rowRefs.current.delete(v.violation_id);
                  }}
                  tabIndex={-1}
                  className="mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]"
                >
                  <div className="flex items-start justify-between gap-[var(--s4)]">
                    <div className="flex-1">
                      <div className="mb-[var(--s3)] flex flex-wrap gap-[var(--s3)]">
                        <span className={`badge ${SEVERITY_BADGE[v.severity].rung}`}>
                          <i>{SEVERITY_BADGE[v.severity].glyph}</i>{v.severity}
                        </span>
                        <span className={`badge ${STATUS_BADGE[v.status].rung}`}>
                          <i>{STATUS_BADGE[v.status].glyph}</i>{v.status}
                        </span>
                      </div>
                      <p className="t-body font-semibold text-[color:var(--bone-100)]">Athlete: {athleteLabel(v)}</p>
                      <p className="t-data">Rule: {ruleLabel(v)}</p>
                      <p className="t-muted mt-[var(--s2)]">
                        {formatGymStamp(v.created_at)}
                      </p>
                      {v.filed_from_film_study ? (
                        <p className="t-body mt-[var(--s3)]">Filed from a Film Study suggestion</p>
                      ) : null}
                      {rowMessages.has(v.violation_id) ? (
                        <p role="alert" className="t-body mt-[var(--s2)]">{rowMessages.get(v.violation_id)}</p>
                      ) : null}
                      {unreadRows.has(v.violation_id) ? (
                        <p className="t-muted mt-[var(--s2)]">Its current state could not be read. Reload to see it.</p>
                      ) : null}
                    </div>
                    {/* aria-disabled, not disabled, while this row's send is
                        out: a disabled button drops focus to the page body.
                        Only the actions the server will accept from this
                        row's current state. resolved and dismissed are
                        terminal: no buttons. An escalated violation comes
                        back down by being resolved, never dismissed. */}
                    <div className="flex flex-col items-end gap-[var(--s2)]">
                      {v.status === 'new' ? (
                        <button
                          onClick={() => { if (!transitioningRef.current.has(v.violation_id)) void transitionViolation(v, 'acknowledge'); }}
                          aria-disabled={transitioningIds.has(v.violation_id)}
                          className="btn--lever min-h-[44px] aria-disabled:opacity-50"
                        >
                          Acknowledge
                        </button>
                      ) : null}
                      {v.status === 'new' || v.status === 'acknowledged' ? (
                        <button
                          onClick={() => { if (!transitioningRef.current.has(v.violation_id)) openDialog(() => setSelectedViolation(v)); }}
                          aria-disabled={transitioningIds.has(v.violation_id)}
                          className="btn--lever min-h-[44px] aria-disabled:opacity-50"
                        >
                          Escalate
                        </button>
                      ) : null}
                      {v.status === 'acknowledged' || v.status === 'escalated' ? (
                        <button
                          onClick={() => { if (!transitioningRef.current.has(v.violation_id)) openDialog(() => setClosing({ violation: v, action: 'resolve' })); }}
                          aria-disabled={transitioningIds.has(v.violation_id)}
                          className="btn--lever min-h-[44px] aria-disabled:opacity-50"
                        >
                          Resolve
                        </button>
                      ) : null}
                      {v.status === 'new' || v.status === 'acknowledged' ? (
                        <button
                          onClick={() => { if (!transitioningRef.current.has(v.violation_id)) openDialog(() => setClosing({ violation: v, action: 'dismiss' })); }}
                          aria-disabled={transitioningIds.has(v.violation_id)}
                          className="btn btn--ghost"
                        >
                          Dismiss
                        </button>
                      ) : null}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
          {/* Older rows, by the server's own position. The rows shown stay
              while it reads; a failed read keeps them and says so. */}
          {!isLoading && dataAuthoritative && nextBefore ? (
            <div className="mt-[var(--s4)] flex flex-wrap items-center gap-[var(--s3)]">
              <button
                type="button"
                ref={olderButtonRef}
                onClick={() => void readOlder()}
                aria-disabled={olderLoading}
                aria-busy={olderLoading}
                className="btn btn--ghost"
              >
                {olderLoading ? 'Reading older…' : 'Show older'}
              </button>
              {olderFailed ? (
                <p role="alert" className="t-muted">Older violations could not be read. Try again.</p>
              ) : null}
            </div>
          ) : null}
        </section>

        {/* The data-subject request queue.
            POST /api/pilot/shadow/data has filed deletion requests since the
            SHADOW runtime slice and nothing anywhere read them, so its
            promised "manual review" had nowhere to happen. It happens here:
            this room is already where the platform puts rows a human owes an
            answer to, and a deletion request parked on a SHADOW admin page
            would be reachable and still never looked at. Below the
            violations list, not between it and its filters (lane AS-10,
            OFF-20). */}
        <ShadowDataDeletionQueue />

        {/* Escalation Modal.
            De-riveted: ppbf.css allows "one ceremonial rivet per screen at
            most" and this dialog wore four, which is Front Office DNA -- a
            riveted card belongs on the records desk, not in the clinic. The
            room's own cabinetry carries it instead, and the dialog now matches
            the closing dialog below it rather than out-dressing it. */}
        {selectedViolation && (
          <AboveTheBars>
          <div className="fixed inset-0 z-[70] flex overflow-y-auto bg-black/70 p-[var(--s4)]">
            <div
              ref={escalateModalRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby="escalate-violation-heading"
              className="m-auto mat-wood w-full max-w-sm rounded-[var(--r-lg)] border border-[color:var(--brass-700)]"
            >
              <div className="p-[var(--s5)]">
                <h3 id="escalate-violation-heading" className="t-command mb-[var(--s4)]" style={{ fontSize: 'var(--t-lg)' }}>Escalate Violation</h3>
                <p className="t-body mb-[var(--s4)]">
                  Athlete: <span className="font-semibold text-[color:var(--bone-100)]">{athleteLabel(selectedViolation)}</span>
                </p>
                <div className="field mb-[var(--s4)]">
                  <label htmlFor="escalate-to-select" className="t-label">Escalate To</label>
                  <select id="escalate-to-select"
                    value={escalateToRole}
                    onChange={(e) => setEscalateToRole(e.target.value)}
                    className="select mt-[var(--s2)]"
                  >
                    <option value="organization_admin">Organization Admin</option>
                    <option value="admin">Platform Admin</option>
                  </select>
                </div>
                {escalateMessage ? (
                  <div role="alert" className="alert alert--warning alert--tight mb-[var(--s4)]">
                    <span className="alert-icon" aria-hidden="true">▲</span>
                    <div className="alert-body">
                      <p className="alert-title">Attention</p>
                      <p className="alert-msg">{escalateMessage}</p>
                    </div>
                  </div>
                ) : null}
                <div className="flex gap-[var(--s4)]">
                  {/* Cancel first in the DOM: the way out is the first thing a
                      keyboard user reaches and a screen reader announces.
                      Off while the send is out, so nothing is thrown away
                      before the server answers; aria-disabled, not disabled,
                      so focus stays in the dialog. */}
                  <button
                    onClick={closeEscalateDialog}
                    aria-disabled={escalateSending}
                    className="btn btn--ghost btn--kiosk flex-1"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={() => void handleEscalate()}
                    aria-disabled={escalateSending}
                    aria-busy={escalateSending}
                    className="btn btn--kiosk flex-1"
                  >
                    Escalate
                  </button>
                </div>
              </div>
            </div>
          </div>
          </AboveTheBars>
        )}

        {/* Resolving or dismissing a violation on a child's record: the durable
            reason, collected in the room instead of in browser chrome. */}
        {closing ? (
          <AboveTheBars>
          <div className="fixed inset-0 z-[70] flex overflow-y-auto bg-black/70 p-[var(--s4)]">
            <div
              ref={closeDialogRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby="close-violation-heading"
              className="m-auto mat-wood w-full max-w-lg rounded-[var(--r-lg)] border border-[color:var(--brass-700)] p-[var(--s5)]"
            >
              <p className="t-eyebrow text-[color:var(--brass-200)]">
                {closing.violation.severity} &middot; {ruleLabel(closing.violation)} &middot; {athleteLabel(closing.violation)}
              </p>
              <h3
                id="close-violation-heading"
                className="t-command mt-[var(--s3)]"
                style={{ fontSize: 'var(--t-lg)' }}
              >
                {closing.action === 'resolve' ? 'Resolve this violation' : 'Dismiss this violation'}
              </h3>
              <p className="t-body mt-[var(--s3)]">
                {closing.action === 'resolve'
                  ? 'This closes the workflow only — it does not clear the athlete and it lifts no restriction. What you write here stays on the record.'
                  : 'The record is kept, never deleted. What you write here is why nobody acted on it.'}
              </p>
              <div className="field mt-[var(--s4)]">
                <label className="t-label" htmlFor="closing-note">
                  {closing.action === 'resolve' ? 'How was this resolved (required)' : 'Why is this being dismissed (required)'}
                </label>
                <textarea
                  id="closing-note"
                  className="textarea input--kiosk"
                  rows={3}
                  value={closingNote}
                  onChange={(event) => {
                    setClosingNote(event.target.value);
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
                <button
                  type="button"
                  onClick={closeClosingDialog}
                  aria-disabled={closeSending}
                  className="btn btn--ghost btn--kiosk flex-1"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void transitionViolation(closing.violation, closing.action, closingNote)}
                  aria-disabled={closeSending}
                  aria-busy={closeSending}
                  className="btn btn--kiosk flex-1"
                >
                  {closing.action === 'resolve' ? 'Resolve' : 'Dismiss'}
                </button>
              </div>
            </div>
          </div>
          </AboveTheBars>
        ) : null}

        <div className="flex flex-wrap gap-[var(--s4)]">
          <Link href="/admin/escalations" className="btn btn--ghost">
            Escalations
          </Link>
          <Link href="/admin/waiver-status?view=all" className="btn btn--ghost">
            Waiver Compliance
          </Link>
          <BackHome />
        </div>
      </div>
    </RoleStandaloneView>
  );
}
