'use client';

// The coach-recorded start day on a gap's card: the first day the athlete did the work (SHADOW U5
// design, docs/current/SHADOW_U5_DID_IT_WORK_DESIGN.md 7.3; the send, re-send and re-read rules are
// section 3's). Staff only. It shows the stored day and nothing about how the work went.
//
// Correctness is the server's: it settles every send, so a late one is stopped or reads as pending.
// Here a change only holds its gap's control until it has a definite answer and a read made after it.
// A change still open when the page is reloaded is not resumed; the next read says pending, or the stored day.

import { useCallback, useEffect, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatGymDay } from '@/src/lib/gymTime';

const ROUTE = '/api/pilot/progression/gaps/start-day';
const ANSWER_WAIT_MS = 15_000;
/** Waits before each re-send. Together longer than the 60 seconds after which the server lets go of an open send. */
export const RESEND_WAITS_MS = [2_000, 4_000, 8_000, 16_000, 32_000];
/** While any gap has a change pending: read again after 3 seconds, doubling to 30. */
const PENDING_READ_MS = { first: 3_000, most: 30_000 };

const UNSETTLED = 'Couldn’t confirm the change. Reload to check.';
const ACCOUNT_CHANGED = 'The signed-in account changed. Reload to check the start day.';
const CANNOT_SAVE = 'This page could not check who is signed in, so it cannot save a start day. Reload to try again.';
const CONFLICT = 'The start day was changed since this page read it. Check it and save again.';

interface GapStartDay {
  gap_id: string;
  evaluation_day: string;
  start_day: string | null;
  start_day_version: number;
  start_day_changed: boolean;
  change_pending: boolean;
}

/** sending: no definite answer yet. held: the page cannot say how it ended, so the control stays off. */
interface SaveState { phase: 'sending' | 'held' | 'done'; message: string }

type Answer = { status: number; body: Record<string, unknown> } | null;

/** One request. Null is no answer: a timeout, a dropped connection, or a success this page cannot read. */
async function ask(path: string, init?: RequestInit, signal?: AbortSignal): Promise<Answer> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  const timer = setTimeout(stop, ANSWER_WAIT_MS);
  signal?.addEventListener('abort', stop);
  try {
    const response = await fetch(`${apiBase()}${path}`, { credentials: 'include', cache: 'no-store', ...init, signal: controller.signal });
    const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (response.ok && !body) return null;
    return { status: response.ok ? 200 : response.status, body: body ?? {} };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}

/** Who is signed in now, or null when that has no answer. Held in memory only; never shown or stored. */
async function signedInAccount(signal?: AbortSignal): Promise<string | null> {
  const id = (await ask('/api/pilot/auth/session', { method: 'POST' }, signal))?.body.account_id;
  return typeof id === 'string' && id !== '' ? id : null;
}

/** The gaps that can take a start day; 'refused' when asking again will not help; 'unread' otherwise. */
function readItems(answer: Answer): GapStartDay[] | 'refused' | 'unread' {
  if (answer && [401, 403, 404].includes(answer.status)) return 'refused';
  if (answer?.status !== 200 || !Array.isArray(answer.body.items)) return 'unread';
  return (answer.body.items as Array<GapStartDay & { can_record_start_day?: unknown }>)
    .filter((item) => item?.can_record_start_day === true);
}

function refusalWords({ status, body }: { status: number; body: Record<string, unknown> }): string {
  if (typeof body.code === 'string' && body.code.startsWith('START_DAY_') && typeof body.error === 'string') return body.error;
  if (status === 401) return 'Your sign-in has ended. Sign in again, then try again. Nothing changed.';
  if (status === 404) return 'This gap could not be found for this athlete, or your access to their work has ended. Nothing changed.';
  return 'The request was refused. Nothing changed.';
}

/**
 * The start days of the athlete on screen. `gaps` is that athlete's list as last read: a new list (another
 * athlete, a gap just confirmed) reads the start days again; an empty one reads nothing.
 */
export function useGapStartDays(athleteId: string, gaps: readonly unknown[]) {
  const [read, setRead] = useState<{ athleteId: string; account: string | null; items: GapStartDay[] | null } | null>(null);
  const [saves, setSaves] = useState<Record<string, SaveState>>({});
  const mounted = useRef(true);
  const selected = useRef('');
  const account = useRef<{ athleteId: string; id: string | null }>({ athleteId: '', id: null });
  const newest = useRef<{ controller: AbortController; done: Promise<boolean> } | null>(null);
  const pending = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  /** Reads now, in place of any read still out. Resolves when the newest read lands: whether it could be read. */
  const readNow = useCallback((wait = PENDING_READ_MS.first): Promise<boolean> => {
    const forAthlete = selected.current;
    clearTimeout(timer.current);
    newest.current?.controller.abort();
    const controller = new AbortController();
    const run = async (): Promise<boolean> => {
      // The account is the one signed in when the athlete was loaded, not asked afresh at save time:
      // after a sign-in in another tab the server refuses the save instead of storing it as that person's.
      // Asked only when there is a day to record.
      const items = readItems(await ask(`${ROUTE}?athlete_id=${encodeURIComponent(forAthlete)}`, undefined, controller.signal));
      let id = account.current.athleteId === forAthlete ? account.current.id : null;
      if (Array.isArray(items) && items.length > 0 && id === null) id = await signedInAccount(controller.signal);
      if (!mounted.current) return false;
      if (newest.current?.controller !== controller) return newest.current?.done ?? false;
      if (controller.signal.aborted) return false;
      account.current = { athleteId: forAthlete, id };
      setRead({ athleteId: forAthlete, account: id, items: Array.isArray(items) ? items : null });
      // A failed read says nothing about a pending change, so it is asked again; a refusal ends the asking.
      if (Array.isArray(items)) pending.current = items.some((item) => item.change_pending);
      else if (items === 'refused') pending.current = false;
      if (pending.current && document.visibilityState !== 'hidden') {
        timer.current = setTimeout(() => void readNowRef.current(Math.min(wait * 2, PENDING_READ_MS.most)), wait);
      }
      return Array.isArray(items);
    };
    const entry = { controller, done: Promise.resolve(false) };
    newest.current = entry;
    entry.done = run();
    return entry.done;
  }, []);
  const readNowRef = useRef(readNow);

  useEffect(() => {
    mounted.current = true;
    const onVisibility = () => {
      clearTimeout(timer.current);
      if (pending.current && document.visibilityState !== 'hidden') {
        timer.current = setTimeout(() => void readNowRef.current(), PENDING_READ_MS.first);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      mounted.current = false;
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  useEffect(() => {
    if (selected.current !== athleteId) pending.current = false;
    selected.current = athleteId;
    if (athleteId && gaps.length > 0) void readNow();
    return () => {
      clearTimeout(timer.current);
      newest.current?.controller.abort();
    };
  }, [athleteId, gaps, readNow]);

  /** Sends one change until it has a definite answer, then reads again. True when it was applied. */
  const save = async (item: GapStartDay, day: string | null): Promise<boolean> => {
    const madeBy = read?.account;
    if (!madeBy) return false;
    const set = (state: SaveState) => {
      if (mounted.current) setSaves((current) => ({ ...current, [item.gap_id]: state }));
    };
    const settle = async (message: string) => {
      // Only a read begun after the answer puts the day back. Another athlete's screen reads on its return.
      let readBack = selected.current !== athleteId;
      for (let tries = 0; !readBack && tries < 3 && mounted.current; tries += 1) {
        readBack = await readNow() || selected.current !== athleteId;
      }
      set(readBack ? { phase: 'done', message } : { phase: 'held', message: UNSETTLED });
    };

    const init = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        athlete_id: athleteId,
        gap_id: item.gap_id,
        day,
        request_id: globalThis.crypto.randomUUID(),
        expected_start_day_version: item.start_day_version,
        made_by_account_id: madeBy,
      }),
    };
    set({ phase: 'sending', message: '' });
    let sends = 0;
    for (const wait of [0, ...RESEND_WAITS_MS]) {
      if (wait > 0) {
        await new Promise((resolve) => { setTimeout(resolve, wait); });
        if (!mounted.current) return false;
        const now = await signedInAccount();
        if (now === null) continue;
        if (now !== madeBy) {
          set({ phase: 'held', message: ACCOUNT_CHANGED });
          return false;
        }
      }
      sends += 1;
      const answer = await ask(ROUTE, init);
      if (!mounted.current) return false;
      if (answer?.status === 200 && (answer.body.status === 'applied' || answer.body.status === 'already_applied')) {
        await settle(day === null ? 'Start day removed.' : '');
        return true;
      }
      if (answer?.body.code === 'START_DAY_VERSION_CONFLICT') {
        await settle(CONFLICT);
        return false;
      }
      if (answer?.body.code === 'SAVE_MADE_BY_ANOTHER_ACCOUNT') {
        set({ phase: 'held', message: ACCOUNT_CHANGED });
        return false;
      }
      // Any other refusal settles only the first send: after a re-send, an earlier one may still land.
      if (answer && answer.status >= 400 && answer.status < 500 && sends === 1) {
        await settle(refusalWords(answer));
        return false;
      }
    }
    set({ phase: 'held', message: UNSETTLED });
    return false;
  };

  const current = read?.athleteId === athleteId && gaps.length > 0 ? read : null;
  return { items: current?.items ?? null, unreadable: current?.items === null, canSave: Boolean(current?.account) && typeof globalThis.crypto?.randomUUID === 'function', saves, save };
}

export function GapStartDayControl({ gapId, gapName, startDays }: Readonly<{
  gapId: string;
  gapName: string;
  startDays: ReturnType<typeof useGapStartDays>;
}>) {
  const [draft, setDraft] = useState<string | null>(null);
  const item = startDays.items?.find((entry) => entry.gap_id === gapId);
  const state = startDays.saves[gapId];
  const unsettled = state?.phase === 'sending' || state?.phase === 'held';
  if (!item) {
    return state?.phase === 'held'
      ? <p role="status" className="t-body mt-[var(--s2)] text-[color:var(--bone-200)]">{state.message}</p>
      : null;
  }

  const off = unsettled || item.change_pending || !startDays.canSave;
  const shown = unsettled || item.change_pending ? null : item.start_day;
  const value = draft ?? shown ?? '';
  const stored = shown ? `Start day: ${formatGymDay(shown)}${item.start_day_changed ? ' (changed)' : ''}.` : '';
  const line = state?.phase === 'sending' ? 'Reading...'
    : state?.phase === 'held' ? state.message
      : item.change_pending ? 'A start-day change is pending confirmation.'
        : [state?.message, stored, startDays.canSave ? '' : CANNOT_SAVE].filter(Boolean).join(' ');
  const send = async (day: string | null) => {
    if (await startDays.save(item, day)) setDraft(null);
  };

  return (
    <div data-surface="kiosk" className="mt-[var(--s3)]" data-testid={`gap-start-day-${gapId}`}>
      <div className="field">
        <label htmlFor={`start-day-${gapId}`} className="t-label">First day the work was done</label>
        <input
          id={`start-day-${gapId}`}
          type="date"
          className="input"
          aria-label={`First day the work was done: ${gapName}`}
          aria-describedby={`start-day-help-${gapId}`}
          min={item.evaluation_day}
          value={value}
          disabled={off}
          onChange={(event) => setDraft(event.target.value)}
        />
        <p id={`start-day-help-${gapId}`} className="t-body text-[color:var(--bone-300)]">
          The day the athlete first did this work, not the day it was assigned.
        </p>
      </div>
      <div className="mt-[var(--s3)] flex flex-wrap gap-[var(--s3)]">
        <button
          type="button"
          className="btn btn--ghost"
          aria-label={`Save start day: ${gapName}`}
          disabled={off || value === '' || value === shown}
          onClick={() => void send(value)}
        >
          Save start day
        </button>
        {shown ? (
          <button
            type="button"
            className="btn btn--ghost"
            aria-label={`Remove start day: ${gapName}`}
            disabled={off}
            onClick={() => void send(null)}
          >
            Remove start day
          </button>
        ) : null}
      </div>
      <p role="status" className="t-body mt-[var(--s2)] text-[color:var(--bone-200)]">{line}</p>
    </div>
  );
}
