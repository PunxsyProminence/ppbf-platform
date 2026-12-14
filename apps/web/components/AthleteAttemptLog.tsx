'use client';

import React, { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatGymDateTime } from '@/src/lib/gymTime';

import { useRereadOnReturn } from './useRereadOnReturn';
import { beginOlderRead, endOlderRead, findAddedRow, useFocusAfterOlder, type OlderGuard } from '@/src/lib/showOlderFocus';

/*
 * BASE-05 Slice 1: the athlete's own attempt log.
 *
 * One surface over the existing training-attempts ledger (owner decision
 * 2026-08-16: every attempt, made or missed -- the misses are the point). It
 * reads and writes ONLY /api/pilot/training-attempts, always for the athlete
 * the session handed it. There is no athlete picker here, no local copy of
 * the list, and no verdict computed on this side: `made` is the server's
 * answer from target + direction, and the list shown is whatever the server
 * returned last. Who may touch which athlete is decided at the API route by
 * the standing access check, not filtered here.
 *
 * No leaderboard, ranking or cross-athlete comparison may be built on this
 * surface -- failure data describes training, never the child.
 */

type MetricKind = 'reps' | 'time_seconds' | 'distance_m' | 'load_kg' | 'rounds' | 'hold_seconds';

const METRIC_OPTIONS: { value: MetricKind; label: string; unit: string }[] = [
  { value: 'reps', label: 'Reps', unit: 'reps' },
  { value: 'time_seconds', label: 'Time (seconds)', unit: 's' },
  { value: 'distance_m', label: 'Distance (metres)', unit: 'm' },
  { value: 'load_kg', label: 'Load (kg)', unit: 'kg' },
  { value: 'rounds', label: 'Rounds', unit: 'rounds' },
  { value: 'hold_seconds', label: 'Hold (seconds)', unit: 's' },
];

// The one context this surface records in. An athlete logging their own
// work on the floor is exactly what open_floor names; the richer contexts
// (assignment, assessment, sparring) belong to the coach's log.
const CONTEXT_TYPE = 'open_floor';

export interface AthleteAttemptRecord {
  attempt_id: string;
  athlete_id: string;
  context_type: string;
  metric_kind: string;
  target_value: string | null;
  achieved_value: string;
  made: boolean | null;
  note: string;
  attempted_at: string;
  // BASE-06: the coach's current review of this attempt, read-only here. The
  // athlete sees what a coach said about their attempt but has no review
  // controls -- reviewing is a coaching action, and the fields below are just
  // the current disposition the server computed.
  review_state?: 'confirmed' | 'corrected' | 'disputed' | null;
  corrected_target_value?: string | null;
  corrected_achieved_value?: string | null;
  corrected_made?: boolean | null;
  review_reason?: string | null;
  // FAIL-1 (CAP-G-002): a staff member recorded this attempt as partly done --
  // what held and what did not. Read-only here: the athlete never marks one
  // (OVERWATCH on #2495, Q1 B), and sees the two lines on their own attempt
  // (Q3 A). Both null when the attempt is not marked.
  partial_held?: string | null;
  partial_did_not_hold?: string | null;
}

interface Props {
  /** The session's athlete record. Null while unknown, or for an account with none. */
  readonly athleteId: string | null;
}

function metricLabel(kind: string): string {
  return METRIC_OPTIONS.find((option) => option.value === kind)?.label ?? kind;
}

function metricUnit(kind: string): string {
  return METRIC_OPTIONS.find((option) => option.value === kind)?.unit ?? '';
}

function resultLabel(made: boolean | null): string {
  if (made === null) return 'Measurement';
  return made ? 'Made' : 'Missed';
}

// Gym time, never the viewer's: an attempt happened on the gym floor, and the
// day it happened must not move for a device set to another timezone.
function formatWhen(iso: string): string {
  return formatGymDateTime(iso) ?? iso;
}

// CAPS-1: the log reads the newest page and "Show older" reads the page before
// the oldest row held. A re-read (return to the screen, or after a save) reads
// the newest rows again down to the oldest row already held, so a return never
// throws away what was scrolled to and a coach's review of an older row shows.
const REREAD_PAGE = 200;
const REREAD_MAX_PAGES = 10;

function isOlder(a: AthleteAttemptRecord, than: AthleteAttemptRecord): boolean {
  if (a.attempted_at !== than.attempted_at) return a.attempted_at < than.attempted_at;
  return a.attempt_id < than.attempt_id;
}

async function readError(response: Response, fallback: string): Promise<string> {
  const payload = (await response.json().catch(() => null)) as { error?: unknown } | null;
  return typeof payload?.error === 'string' && payload.error.trim() !== '' ? payload.error : fallback;
}

// The coach's current review, shown to the athlete read-only. A correction
// never hides the athlete's own numbers -- those stay on the row above; this
// only adds what the coach said. A dispute shows the disagreement, not a
// verdict, because a disputed attempt has no effective verdict.
function CoachReviewNote({ item }: { item: AthleteAttemptRecord }) {
  const state = item.review_state ?? null;
  if (!state) return null;
  if (state === 'confirmed') {
    return (
      <p className="t-muted" role="status">Coach confirmed this attempt.</p>
    );
  }
  if (state === 'corrected') {
    const target = item.corrected_target_value;
    return (
      <p className="t-muted" role="status">
        Coach correction: {item.corrected_achieved_value}{target !== null && target !== undefined ? ` / ${target}` : ''} {metricUnit(item.metric_kind)} · {resultLabel(item.corrected_made ?? null)}
        {item.review_reason ? ` — ${item.review_reason}` : ''}
      </p>
    );
  }
  return (
    <p className="alert-title" role="status">
      Coach disputed this attempt{item.review_reason ? ` — ${item.review_reason}` : ''}
    </p>
  );
}

export default function AthleteAttemptLog({ athleteId }: Props) {
  const [items, setItems] = useState<AthleteAttemptRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [metricKind, setMetricKind] = useState<MetricKind>('reps');
  const [achieved, setAchieved] = useState('');
  const [target, setTarget] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  // One save per press (#1529): a ref, because two presses in one tick both
  // read the same `saving` and both got through.
  const savingRef = useRef(false);
  // ATTEMPTLINK-1 (R2 B-F9): the id the last press was sent with, kept with the
  // values it was sent for; a retry of the same values sends it again, and a
  // confirmed save drops it. `latest` is what is typed now, so only what was
  // sent is cleared (R2 B-F8 for this form).
  const pendingAttempt = useRef<{ id: string; signature: string } | null>(null);
  const latest = useRef({ achieved: '', target: '', note: '' });
  useEffect(() => {
    latest.current = { achieved, target, note };
  });
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const itemsRef = useRef<AthleteAttemptRecord[]>([]);
  // True once a read has answered, so a return to an empty log is not a first read.
  const readOnceRef = useRef(false);
  // The athlete the held rows belong to: a different athlete starts from nothing.
  const heldForRef = useRef(athleteId);
  const [hasMore, setHasMore] = useState(false);
  // The "Show older" read, with the athlete it is for: its words and its Loading state show only on that athlete's log.
  const [olderState, setOlderState] = useState<{ athleteId: string | null; loading: boolean; error: string | null }>(
    { athleteId: null, loading: false, error: null },
  );
  const olderHere = olderState.athleteId === athleteId ? olderState : { athleteId, loading: false, error: null };
  const olderLoading = olderHere.loading;
  const olderError = olderHere.error;
  const olderGuard = useRef<OlderGuard['current']>(null) as OlderGuard;
  const athleteNow = useRef(athleteId);
  useEffect(() => {
    athleteNow.current = athleteId;
  });
  const listRef = useRef<HTMLUListElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusAfterOlder = useFocusAfterOlder();

  const showItems = useCallback((next: AthleteAttemptRecord[], more: boolean) => {
    itemsRef.current = next;
    setItems(next);
    setHasMore(more);
  }, []);

  const fetchPage = useCallback(async (signal: AbortSignal | undefined, before?: AthleteAttemptRecord, limit?: number) => {
    const cursor = (limit ? `&limit=${limit}` : '') + (before
      ? `&before_at=${encodeURIComponent(before.attempted_at)}&before_id=${encodeURIComponent(before.attempt_id)}`
      : '');
    const response = await fetch(
      `${apiBase()}/api/pilot/training-attempts?athlete_id=${encodeURIComponent(athleteId ?? '')}${cursor}`,
      { method: 'GET', credentials: 'include', signal },
    );
    if (!response.ok) {
      // Always the same fixed sentence, with the server's reason attached
      // when it gave one -- never the reason alone, which could read as if
      // the list were the problem rather than the read.
      const reason = await readError(response, '');
      throw new Error(reason ? `Could not load your attempts (${reason})` : 'Could not load your attempts');
    }
    const payload = (await response.json().catch(() => null)) as { items?: unknown; has_more?: unknown } | null;
    if (!payload || !Array.isArray(payload.items)) {
      throw new Error('Could not load your attempts');
    }
    return { items: payload.items as AthleteAttemptRecord[], hasMore: payload.has_more === true };
  }, [athleteId]);

  // The panel's own read (REREAD-1): newest page, merged over what is held.
  // A failed re-read keeps the list on screen; only a first read that fails
  // shows the error.
  const read = useCallback(async (signal: AbortSignal) => {
    if (!athleteId) return;
    if (heldForRef.current !== athleteId) {
      heldForRef.current = athleteId;
      itemsRef.current = [];
      readOnceRef.current = false;
    }
    const first = !readOnceRef.current;
    if (first) setLoading(true);
    try {
      const target = itemsRef.current[itemsRef.current.length - 1];
      let rows: AthleteAttemptRecord[] = [];
      let more = false;
      for (let i = 0; i < REREAD_MAX_PAGES; i += 1) {
        const page = await fetchPage(signal, rows[rows.length - 1], target ? REREAD_PAGE : undefined);
        if (signal.aborted) return;
        rows = [...rows, ...page.items];
        more = page.hasMore;
        const last = rows[rows.length - 1];
        if (!more || !last || !target || !isOlder(target, last)) break;
      }
      showItems(rows, more);
      readOnceRef.current = true;
      setLoadError(null);
    } catch (error) {
      if (signal.aborted) return;
      if (first) {
        showItems([], false);
        setLoadError(error instanceof Error && error.message ? error.message : 'Could not load your attempts');
      }
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [athleteId, fetchPage, showItems]);

  const reload = useRereadOnReturn(read);

  const showOlder = useCallback(async () => {
    const oldest = itemsRef.current[itemsRef.current.length - 1];
    const forAthlete = athleteId;
    if (!oldest || !forAthlete) return;
    const readOut = beginOlderRead(olderGuard, forAthlete);
    if (!readOut) return;
    setOlderState({ athleteId: forAthlete, loading: true, error: null });
    try {
      const page = await fetchPage(undefined, oldest);
      // A re-read that landed while this was in flight has replaced the rows
      // and already holds these ones: drop the stale page, never append twice.
      const held = itemsRef.current;
      if (athleteNow.current !== forAthlete || held[held.length - 1]?.attempt_id !== oldest.attempt_id) return;
      showItems([...held, ...page.items], page.hasMore);
      // The last page takes the button away: focus goes to the first row added, else the heading.
      if (!page.hasMore) {
        const firstAdded = page.items[0]?.attempt_id ?? null;
        focusAfterOlder(() => findAddedRow(listRef.current, firstAdded) ?? headingRef.current);
      }
    } catch {
      // Only the athlete the read was for hears of its failure.
      setOlderState((now) => (now.athleteId === forAthlete ? { ...now, error: 'Could not load older attempts' } : now));
    } finally {
      endOlderRead(olderGuard, readOut);
      setOlderState((now) => (now.athleteId === forAthlete ? { ...now, loading: false } : now));
    }
  }, [athleteId, fetchPage, focusAfterOlder, showItems]);

  const submit = useCallback(async (event: FormEvent) => {
    event.preventDefault();
    if (!athleteId || saving || savingRef.current) return;
    setSaveError(null);
    setSaved(false);

    const achievedValue = Number(achieved);
    if (achieved.trim() === '' || !Number.isFinite(achievedValue) || achievedValue < 0) {
      setSaveError('Enter what you got as a number of 0 or more.');
      return;
    }
    let targetValue: number | null = null;
    if (target.trim() !== '') {
      targetValue = Number(target);
      if (!Number.isFinite(targetValue) || targetValue <= 0) {
        setSaveError('Target must be a number above 0, or leave it blank for a measurement.');
        return;
      }
    }

    savingRef.current = true;
    setSaving(true);
    try {
      const body: Record<string, unknown> = {
        athlete_id: athleteId,
        metric_kind: metricKind,
        context_type: CONTEXT_TYPE,
        target_value: targetValue,
        achieved_value: achievedValue,
      };
      const trimmedNote = note.trim();
      if (trimmedNote !== '') body.note = trimmedNote;

      const signature = JSON.stringify(body);
      if (!pendingAttempt.current || pendingAttempt.current.signature !== signature) {
        pendingAttempt.current = { id: crypto.randomUUID(), signature };
      }
      const sent = { achieved, target, note };
      const response = await fetch(`${apiBase()}/api/pilot/training-attempts`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...body, attempt_id: pendingAttempt.current.id }),
      });
      if (!response.ok) {
        throw new Error(await readError(response, 'Attempt was not saved'));
      }
      pendingAttempt.current = null;
      const now = latest.current;
      setAchieved(now.achieved === sent.achieved ? '' : now.achieved);
      setTarget(now.target === sent.target ? '' : now.target);
      setNote(now.note === sent.note ? '' : now.note);
      setSaved(true);
      // The list is the server's. Re-read it rather than appending locally.
      reload();
    } catch (error) {
      setSaveError(error instanceof Error && error.message ? error.message : 'Attempt was not saved');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [achieved, athleteId, reload, metricKind, note, saving, target]);

  const canRecord = Boolean(athleteId) && !saving && !loading;

  return (
    <section className="space-y-[var(--s5)]" aria-labelledby="athlete-attempt-log-heading">
      <div className="space-y-[var(--s2)]">
        <h3 id="athlete-attempt-log-heading" ref={headingRef} tabIndex={-1} className="t-label">Attempt Log</h3>
        <p className="t-muted text-[length:var(--t-sm)]">
          Open-floor attempts you record yourself. Every attempt, made or missed — the misses are the point. Write down what you went for and what you got.
        </p>
      </div>

      {!athleteId && (
        <p className="t-muted text-[length:var(--t-sm)]" role="status">
          This account is not linked to an athlete record yet, so there is nothing to log against.
        </p>
      )}

      <form onSubmit={submit} className="space-y-[var(--s4)]" aria-label="Record an attempt">
        <div className="space-y-[var(--s2)]">
          <label className="t-label block" htmlFor="athlete-attempt-metric">What you measured</label>
          <select
            id="athlete-attempt-metric"
            className="select"
            value={metricKind}
            onChange={(event) => setMetricKind(event.target.value as MetricKind)}
            disabled={!canRecord}
          >
            {METRIC_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </div>

        <div className="space-y-[var(--s2)]">
          <label className="t-label block" htmlFor="athlete-attempt-achieved">What you got</label>
          <input
            id="athlete-attempt-achieved"
            className="input input--kiosk"
            type="number"
            inputMode="decimal"
            min={0}
            step="any"
            value={achieved}
            onChange={(event) => setAchieved(event.target.value)}
            disabled={!canRecord}
          />
        </div>

        <div className="space-y-[var(--s2)]">
          <label className="t-label block" htmlFor="athlete-attempt-target">
            Target (optional — no target means a measurement)
          </label>
          <input
            id="athlete-attempt-target"
            className="input input--kiosk"
            type="number"
            inputMode="decimal"
            min={0}
            step="any"
            value={target}
            onChange={(event) => setTarget(event.target.value)}
            disabled={!canRecord}
          />
        </div>

        <div className="space-y-[var(--s2)]">
          <label className="t-label block" htmlFor="athlete-attempt-note">Note (optional)</label>
          <textarea
            id="athlete-attempt-note"
            className="input input--kiosk"
            rows={2}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            disabled={!canRecord}
          />
        </div>

        {saveError && (
          <p className="alert-title" role="alert">{saveError}</p>
        )}
        {saved && !saveError && (
          <p className="t-muted text-[length:var(--t-sm)]" role="status">Attempt saved.</p>
        )}

        <button type="submit" className="btn btn--kiosk disabled:opacity-50 disabled:grayscale" disabled={!canRecord}>
          {saving ? 'Recording…' : 'Record attempt'}
        </button>
      </form>

      <div className="space-y-[var(--s3)] pt-[var(--s4)] border-t-2 border-[color:var(--brass-700)]">
        <h4 className="t-label">Your attempts</h4>
        {loading && <p className="t-muted text-[length:var(--t-sm)]">Loading your attempts…</p>}
        {loadError && !loading && (
          <div className="space-y-[var(--s3)]">
            <p className="alert-title" role="alert">{loadError}</p>
            <button type="button" onClick={() => reload()} className="btn btn--ghost min-h-[var(--tap)]">
              Try again
            </button>
          </div>
        )}
        {!loading && !loadError && athleteId && items.length === 0 && (
          <p className="t-muted">No attempts recorded yet</p>
        )}
        {!loading && !loadError && items.length > 0 && (
          <ul ref={listRef} className="space-y-[var(--s3)]">
            {items.map((item) => (
              <li key={item.attempt_id} data-row-key={item.attempt_id} tabIndex={-1} className="space-y-[var(--s1)]">
                <div className="flex flex-wrap items-baseline gap-x-[var(--s3)]">
                  <span className="t-data">
                    {item.achieved_value}{item.target_value !== null ? ` / ${item.target_value}` : ''} {metricUnit(item.metric_kind)}
                  </span>
                  <span className="t-label">{metricLabel(item.metric_kind)}</span>
                  <span className="t-label">{item.partial_held ? 'Partly done' : resultLabel(item.made)}</span>
                </div>
                {item.partial_held && (
                  <p className="t-muted text-[length:var(--t-sm)]">
                    Held: {item.partial_held} · Did not hold: {item.partial_did_not_hold}
                  </p>
                )}
                <div className="t-muted text-[length:var(--t-xs)]">
                  <span>{formatWhen(item.attempted_at)}</span>
                  {item.note !== '' && <span> · {item.note}</span>}
                </div>
                <CoachReviewNote item={item} />
              </li>
            ))}
          </ul>
        )}
        {!loading && !loadError && hasMore && (
          <div className="space-y-[var(--s3)]">
            {olderError && <p className="alert-title" role="alert">{olderError}</p>}
            <button
              type="button"
              onClick={() => void showOlder()}
              aria-disabled={olderLoading}
              className="btn btn--ghost min-h-[var(--tap)]"
            >
              {olderLoading ? 'Loading…' : olderError ? 'Try again' : 'Show older'}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
